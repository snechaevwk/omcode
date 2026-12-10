// OM Code fork: agent modes. A mode is a team of reusable roles and a flow between them; a run
// of a mode starts with a thread and drives each role's turns until the flow ends.
import * as Schema from "effect/Schema";

import { MessageId } from "./baseSchemas.ts";
import { ChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { OrchestrationV2ThreadLaunchInput } from "./orchestrationV2.ts";
import { ThreadUsageSummary } from "./omThreadUsage.ts";

const Slug = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/));

export const AgentRole = Schema.Struct({
  id: Slug,
  name: Schema.String,
  description: Schema.String,
  /** CSS colour for the role's nodes and chips. */
  color: Schema.String,
  /** Markdown prepended to every prompt this role gets. */
  instructions: Schema.String,
  /** Null follows the thread's model: the one picked in the composer, or the project default. */
  model: Schema.NullOr(ModelSelection),
  /** Null follows the thread's permission mode. */
  runtimeMode: Schema.NullOr(RuntimeMode),
});
export type AgentRole = typeof AgentRole.Type;

/**
 * What a role reports at the end of its step. The report's `outcome` picks the route.
 * `plan` makes the steps a `foreach` step works through; `triage` can add to them.
 */
export const AgentReportKind = Schema.Literals(["plan", "work", "verdict", "triage", "custom"]);
export type AgentReportKind = typeof AgentReportKind.Type;

const AGENT_REPORT_OUTCOMES: Record<Exclude<AgentReportKind, "custom">, ReadonlyArray<string>> = {
  plan: ["planned"],
  work: ["done", "blocked"],
  verdict: ["pass", "changes"],
  triage: ["revise", "proceed"],
};

export const AgentAction = Schema.Literals(["run_tests", "open_pr"]);
export type AgentAction = typeof AgentAction.Type;

const AGENT_ACTION_OUTCOMES: Record<AgentAction, ReadonlyArray<string>> = {
  run_tests: ["pass", "fail"],
  open_pr: [],
};

/** Where an outcome goes: a step, the end of the run, or back to the step that sent work here. */
export const AGENT_ROUTE_END = "end";
export const AGENT_ROUTE_RETURN = "$return";

export const AgentModeStep = Schema.Struct({
  id: Slug,
  /** A role does the step, or the server runs a built-in action. */
  kind: Schema.Literals(["agent", "action"]),
  role: Schema.optional(Slug),
  report: Schema.optional(AgentReportKind),
  /** The outcomes of a `custom` report. */
  outcomes: Schema.optional(Schema.Array(Slug)),
  action: Schema.optional(AgentAction),
  /** What this step asks for, added after the built-in instructions of its report kind. */
  prompt: Schema.optional(Schema.String),
  /** For `run_tests`: the command, instead of the one the plan named. */
  command: Schema.optional(Schema.String),
  /** Repeat the step once per pending plan step before following its success route. */
  foreach: Schema.optional(Schema.Boolean),
  /** Pause after the step until the user approves, redoes or aborts. */
  approve: Schema.optional(Schema.Boolean),
  /** Outcome → step id, `end`, or `$return`. The first outcome is the success route. */
  routes: Schema.Record(Schema.String, Schema.String),
});
export type AgentModeStep = typeof AgentModeStep.Type;

export const AgentModeLimits = Schema.Struct({
  /** Times one handoff `from->to` may happen. */
  maxEdges: Schema.Record(Schema.String, Schema.Number),
  /** Moves between steps in total. A `foreach` step repeating itself does not count. */
  maxHandoffs: Schema.Number,
});
export type AgentModeLimits = typeof AgentModeLimits.Type;

export const AgentMode = Schema.Struct({
  id: Slug,
  name: Schema.String,
  description: Schema.String,
  start: Schema.String,
  /** In order: the first step's path is drawn as the main line. */
  steps: Schema.Array(AgentModeStep),
  limits: AgentModeLimits,
});
export type AgentMode = typeof AgentMode.Type;

export const AgentModesDocument = Schema.Struct({
  version: Schema.Literal(1),
  roles: Schema.Array(AgentRole),
  modes: Schema.Array(AgentMode),
});
export type AgentModesDocument = typeof AgentModesDocument.Type;

/** The outcomes a step can end with, in route order: the first is its success. */
export const agentStepOutcomes = (step: AgentModeStep): ReadonlyArray<string> => {
  if (step.kind === "action")
    return step.action === undefined ? [] : AGENT_ACTION_OUTCOMES[step.action];
  if (step.report === undefined) return [];
  if (step.report === "custom") return step.outcomes ?? [];
  return AGENT_REPORT_OUTCOMES[step.report];
};

/** A mode's roles in the order its flow first reaches them, so the role that starts it leads. */
export const agentModeRoles = (
  mode: AgentMode,
  roles: ReadonlyArray<AgentRole>,
): ReadonlyArray<AgentRole> => {
  const order: Array<string> = [];
  const add = (step: AgentModeStep) => {
    if (step.role !== undefined && !order.includes(step.role)) order.push(step.role);
  };
  const seen = new Set<string>();
  const queue = [mode.start];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const step = mode.steps.find((candidate) => candidate.id === id);
    if (step === undefined) continue;
    add(step);
    for (const outcome of agentStepOutcomes(step)) {
      const target = step.routes[outcome];
      if (target !== undefined) queue.push(target);
    }
  }
  for (const step of mode.steps) add(step);
  return order.flatMap((id) => roles.filter((role) => role.id === id));
};

export interface AgentModeProblem {
  readonly message: string;
  /** The step it is about, when it is about one. */
  readonly step?: string;
}

/** What keeps a mode from running. Empty when it can run. */
export const validateAgentMode = (
  mode: AgentMode,
  roles: ReadonlyArray<AgentRole>,
): ReadonlyArray<AgentModeProblem> => {
  const problems: Array<AgentModeProblem> = [];
  const ids = new Set<string>();
  for (const step of mode.steps) {
    if (ids.has(step.id))
      problems.push({ step: step.id, message: `Step id "${step.id}" is used twice.` });
    ids.add(step.id);
  }
  if (mode.name.trim() === "") problems.push({ message: "The mode needs a name." });
  if (mode.steps.length === 0) problems.push({ message: "The mode needs at least one step." });
  else if (!ids.has(mode.start))
    problems.push({ message: `The start step "${mode.start}" does not exist.` });
  const roleIds = new Set(roles.map((role) => role.id));
  const hasPlan = mode.steps.some((step) => step.kind === "agent" && step.report === "plan");
  for (const step of mode.steps) {
    const at = (message: string) => problems.push({ step: step.id, message });
    if (step.kind === "agent") {
      if (step.role === undefined || !roleIds.has(step.role)) at("Pick a role for this step.");
      if (step.report === undefined) at("Pick what this step reports.");
      if (step.report === "custom" && (step.outcomes ?? []).length === 0)
        at("A custom report needs at least one outcome.");
      if (step.foreach === true && !hasPlan)
        at("Repeating per plan step needs a planning step in the mode.");
    } else if (step.action === undefined) at("Pick an action.");
    if (step.id === mode.start && step.kind !== "agent")
      at("The mode must start with a role: the first role works in your thread.");
    const outcomes = agentStepOutcomes(step);
    for (const outcome of outcomes) {
      const target = step.routes[outcome];
      if (target === undefined || target === "") {
        at(`Choose where "${outcome}" goes.`);
        continue;
      }
      if (target === AGENT_ROUTE_RETURN) {
        if (step.report !== "triage") at(`Only a triage step can return ("${outcome}").`);
        continue;
      }
      if (target !== AGENT_ROUTE_END && !ids.has(target))
        at(`"${outcome}" goes to a missing step "${target}".`);
    }
  }
  // Steps no route reaches never run, which is almost always a mistake in the routes.
  const reached = new Set<string>();
  const queue = ids.has(mode.start) ? [mode.start] : [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (reached.has(id)) continue;
    reached.add(id);
    const step = mode.steps.find((candidate) => candidate.id === id);
    if (step === undefined) continue;
    for (const target of Object.values(step.routes)) if (ids.has(target)) queue.push(target);
  }
  for (const step of mode.steps) {
    if (!reached.has(step.id))
      problems.push({ step: step.id, message: "No route leads to this step." });
  }
  return problems;
};

export const AgentPlanStep = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  instructions: Schema.String,
  status: Schema.Literals(["pending", "done", "blocked"]),
  /** The path of the plan checkout this step changes. */
  checkout: Schema.optional(Schema.String),
});
export type AgentPlanStep = typeof AgentPlanStep.Type;

/** A checkout the plan set up in another repository, which the run then works in. */
export const AgentPlanCheckout = Schema.Struct({
  path: Schema.String,
  testCommand: Schema.NullOr(Schema.String),
});
export type AgentPlanCheckout = typeof AgentPlanCheckout.Type;

export const AgentModeRunEntry = Schema.Struct({
  step: Schema.String,
  /** Role name, or the action. */
  by: Schema.String,
  outcome: Schema.String,
  summary: Schema.String,
  /** The rest of the report: the plan, issues, decisions, or the end of the test output. */
  details: Schema.optional(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  at: Schema.String,
});
export type AgentModeRunEntry = typeof AgentModeRunEntry.Type;

/** How often a run had to go round again. Absent on runs from before it was counted. */
export const AgentModeRunCounters = Schema.Struct({
  /** A role ended its turn without a valid report and was asked again. */
  reportRetries: Schema.Number,
  /** A failed step was tried again (Retry step). */
  stepRetries: Schema.Number,
  /** A step was redone with a note after the user saw its report. */
  redos: Schema.Number,
  /** The run went on past a loop limit (Continue anyway). */
  limitOverrides: Schema.Number,
  /** Work sent back along a non-success route, by `from->to`: failed tests, changes, blocked. */
  cycles: Schema.Record(Schema.String, Schema.Number),
});
export type AgentModeRunCounters = typeof AgentModeRunCounters.Type;

export const EMPTY_AGENT_MODE_RUN_COUNTERS: AgentModeRunCounters = {
  reportRetries: 0,
  stepRetries: 0,
  redos: 0,
  limitOverrides: 0,
  cycles: {},
};

export const AgentModeRunStatus = Schema.Literals([
  "running",
  /** Waits for the user: an approval, a limit that was reached, or a role's blocker. */
  "waiting",
  "completed",
  "failed",
  "cancelled",
]);
export type AgentModeRunStatus = typeof AgentModeRunStatus.Type;

export const AgentModeRun = Schema.Struct({
  /** The lead thread's id: a thread has at most one run. */
  runId: Schema.String,
  projectId: Schema.String,
  /** The mode and roles as they were when the run started. Later edits do not change a run. */
  mode: AgentMode,
  roles: Schema.Array(AgentRole),
  task: Schema.String,
  /** What the user asked for after the run had ended; each one ran the flow again. */
  followUps: Schema.optional(
    Schema.Array(
      Schema.Struct({ messageId: Schema.String, text: Schema.String, at: Schema.String }),
    ),
  ),
  status: AgentModeRunStatus,
  /** Why it waits, failed or ended. */
  detail: Schema.NullOr(Schema.String),
  /**
   * What waits on the user, when `status` is `waiting`. `blocker`: a role reported something no
   * role in the run can get past, such as a repository nobody has access to.
   */
  waiting: Schema.NullOr(Schema.Literals(["approval", "limit", "blocker"])),
  current: Schema.NullOr(Schema.String),
  plan: Schema.NullOr(
    Schema.Struct({
      summary: Schema.String,
      testCommand: Schema.NullOr(Schema.String),
      steps: Schema.Array(AgentPlanStep),
      /** Where the changes go instead of the thread's checkout, when the plan names any. */
      checkouts: Schema.optional(Schema.Array(AgentPlanCheckout)),
    }),
  ),
  history: Schema.Array(AgentModeRunEntry),
  visits: Schema.Record(Schema.String, Schema.Number),
  edges: Schema.Record(Schema.String, Schema.Number),
  handoffs: Schema.Number,
  /** Role id → the thread it works in. The lead role's is the run's own thread. */
  roleThreads: Schema.Record(Schema.String, Schema.String),
  counters: Schema.optional(AgentModeRunCounters),
  startedAt: Schema.String,
  updatedAt: Schema.String,
});
export type AgentModeRun = typeof AgentModeRun.Type;

/** When the run's current round started: its last follow-up, or the run itself. */
export const agentModeRoundStartedAt = (
  run: Pick<AgentModeRun, "startedAt" | "followUps">,
): string => run.followUps?.at(-1)?.at ?? run.startedAt;

export class AgentModesError extends Schema.TaggedError<AgentModesError>()("AgentModesError", {
  message: Schema.String,
}) {}

export const AgentModesSubscribeInput = Schema.Struct({});
export const AgentModesSaveRoleInput = Schema.Struct({ role: AgentRole });
export const AgentModesSaveModeInput = Schema.Struct({ mode: AgentMode });
export const AgentModesDeleteInput = Schema.Struct({ id: Schema.String });
export const AgentModesResetInput = Schema.Struct({});
export const AgentModesLaunchInput = Schema.Struct({
  modeId: Schema.String,
  /** The thread launch the composer would have sent for a solo thread. */
  launch: OrchestrationV2ThreadLaunchInput,
});
export type AgentModesLaunchInput = typeof AgentModesLaunchInput.Type;
export const AgentModesSubscribeRunInput = Schema.Struct({ runId: Schema.String });
export const AgentModesRunUpdate = Schema.Struct({ run: Schema.NullOr(AgentModeRun) });
/** A run still going, as the sidebar shows it on the thread it started in. */
export const AgentModesActiveRun = Schema.Struct({
  runId: Schema.String,
  status: Schema.Literals(["running", "waiting"]),
  waiting: Schema.NullOr(Schema.Literals(["approval", "limit", "blocker"])),
  startedAt: Schema.String,
});
export type AgentModesActiveRun = typeof AgentModesActiveRun.Type;
export const AgentModesActiveRuns = Schema.Struct({ runs: Schema.Array(AgentModesActiveRun) });
export const AgentModesRunUsageInput = Schema.Struct({ runId: Schema.String });
/** Tokens and estimated cost of the run's threads, per role and in total. */
export const AgentModesRunUsage = Schema.Struct({
  total: Schema.NullOr(ThreadUsageSummary),
  roles: Schema.Array(
    Schema.Struct({
      roleId: Schema.String,
      roleName: Schema.String,
      threadId: Schema.String,
      usage: Schema.NullOr(ThreadUsageSummary),
    }),
  ),
});
export type AgentModesRunUsage = typeof AgentModesRunUsage.Type;
export const AgentModesControlInput = Schema.Struct({
  runId: Schema.String,
  action: Schema.Literals(["approve", "redo", "continue", "abort"]),
  /** With `redo`: what the role should do differently, or the answer to its blocker. */
  note: Schema.optional(Schema.String),
});
export type AgentModesControlInput = typeof AgentModesControlInput.Type;
export const AgentModesMutationResult = Schema.Struct({});
/** A message sent in the thread of a run that ended: it runs the flow again from its start. */
export const AgentModesFollowUpInput = Schema.Struct({
  runId: Schema.String,
  messageId: MessageId,
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  context: Schema.optional(OrchestrationMessageContext),
});
export type AgentModesFollowUpInput = typeof AgentModesFollowUpInput.Type;

/** Workflow origin name role threads carry, so they stay out of thread lists. */
export const OM_AGENT_MODE_ORIGIN = "om-agent-mode";

/** The thread a role works in during a run; the lead role works in the run's own thread. */
export const agentModeRoleThreadId = (runId: string, roleId: string): string =>
  `${OM_AGENT_MODE_ORIGIN}:${runId}:${roleId}`;

/** The run a thread belongs to: its own for a lead thread, or the one its role thread names. */
export const agentModeRunIdOf = (threadId: string): string => {
  const prefix = `${OM_AGENT_MODE_ORIGIN}:`;
  const end = threadId.lastIndexOf(":");
  return threadId.startsWith(prefix) && end > prefix.length
    ? threadId.slice(prefix.length, end)
    : threadId;
};
