// How a mode run moves: what a report does to the plan, and which step comes next. Pure, so the
// routing rules (baton's) are tested without threads.
import {
  AGENT_ROUTE_END,
  AGENT_ROUTE_RETURN,
  type AgentMode,
  AgentModeRun,
  type AgentModeRunCounters,
  EMPTY_AGENT_MODE_RUN_COUNTERS,
  type AgentModeStep,
  type AgentPlanStep,
  agentStepOutcomes,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/** What a role hands back. Fields a report kind does not use are absent. */
const ReportedPlanStep = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  instructions: Schema.String,
  checkout: Schema.optional(Schema.NullOr(Schema.String)),
});

export const AgentReport = Schema.Struct({
  outcome: Schema.String,
  summary: Schema.String,
  steps: Schema.optional(Schema.Array(ReportedPlanStep)),
  testCommand: Schema.optional(Schema.NullOr(Schema.String)),
  checkouts: Schema.optional(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        testCommand: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  issues: Schema.optional(
    Schema.Array(
      Schema.Struct({
        title: Schema.String,
        detail: Schema.String,
        severity: Schema.optional(Schema.String),
        location: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  accepted: Schema.optional(Schema.Array(Schema.String)),
  rejected: Schema.optional(
    Schema.Array(Schema.Struct({ issue: Schema.String, reason: Schema.String })),
  ),
  newSteps: Schema.optional(Schema.Array(ReportedPlanStep)),
  /** What no role in the run can get past; the run stops for the user. */
  blocker: Schema.optional(Schema.NullOr(Schema.String)),
});
export type AgentReport = typeof AgentReport.Type;

/** A turn the run is waiting on, kept so a restart waits for it instead of asking again. */
export const PendingTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  /** 0 for the step's own turn, then 1 for the one asking again for its report. */
  attempt: Schema.Number,
});

/** What the server keeps of a run besides what clients see. */
export const RunRecord = Schema.Struct({
  run: AgentModeRun,
  /** The step that sent work to the current one, which `$return` goes back from. */
  cameFrom: Schema.NullOr(Schema.String),
  /** Plan step a `foreach` step is on. */
  planStep: Schema.NullOr(Schema.String),
  /** Bumps for every step started, so each turn's command id is new. */
  seq: Schema.Number,
  turn: Schema.NullOr(PendingTurn),
  note: Schema.NullOr(Schema.String),
  /** The end of the last test output, for the next prompt. */
  testOutput: Schema.NullOr(Schema.String),
  /** The report a step waiting for approval ended with. */
  held: Schema.NullOr(AgentReport),
  /** Issues of the last request for changes, for the triage prompt. */
  requests: Schema.NullOr(Schema.String),
});
export type RunRecord = typeof RunRecord.Type;

export const stepOf = (mode: AgentMode, id: string): AgentModeStep | undefined =>
  mode.steps.find((step) => step.id === id);

export const pendingPlanStep = (run: AgentModeRun): AgentPlanStep | undefined =>
  run.plan?.steps.find((step) => step.status === "pending");

const toPlanStep = (planStep: typeof ReportedPlanStep.Type, id: string): AgentPlanStep => ({
  id,
  title: planStep.title,
  instructions: planStep.instructions,
  status: "pending",
  ...(planStep.checkout?.trim() ? { checkout: planStep.checkout.trim() } : {}),
});

/** The plan and request notes after `step` reported `report`. */
export const applyReport = (
  record: RunRecord,
  step: AgentModeStep,
  report: AgentReport,
): RunRecord => {
  let run = record.run;
  let requests = record.requests;
  if (step.report === "plan") {
    const checkouts = (report.checkouts ?? [])
      .map((checkout) => ({
        path: checkout.path.trim(),
        testCommand: checkout.testCommand?.trim() || null,
      }))
      .filter((checkout) => checkout.path !== "");
    run = {
      ...run,
      plan: {
        summary: report.summary,
        testCommand: report.testCommand ?? null,
        steps: (report.steps ?? []).map((planStep) => toPlanStep(planStep, planStep.id)),
        ...(checkouts.length > 0 ? { checkouts } : {}),
      },
    };
  }
  if (step.foreach === true && run.plan !== null && record.planStep !== null) {
    const status = report.outcome === agentStepOutcomes(step)[0] ? "done" : "blocked";
    run = {
      ...run,
      plan: {
        ...run.plan,
        steps: run.plan.steps.map((planStep) =>
          planStep.id === record.planStep ? { ...planStep, status } : planStep,
        ),
      },
    };
  }
  if (step.report === "triage" && report.outcome === "revise" && run.plan !== null) {
    const taken = new Set(run.plan.steps.map((planStep) => planStep.id));
    const added = (report.newSteps ?? []).map((planStep, index) =>
      toPlanStep(
        planStep,
        taken.has(planStep.id)
          ? `${planStep.id}-${run.plan!.steps.length + index + 1}`
          : planStep.id,
      ),
    );
    // A blocked step stays blocked: the new steps do the work instead of it.
    run = { ...run, plan: { ...run.plan, steps: [...run.plan.steps, ...added] } };
  }
  const success = agentStepOutcomes(step)[0];
  if (report.outcome !== success && (report.issues ?? []).length > 0) {
    const issues = (report.issues ?? []).map(
      (issue) =>
        `- ${issue.title}${issue.severity ? ` (${issue.severity})` : ""}${issue.location ? ` at ${issue.location}` : ""}: ${issue.detail}`,
    );
    // Reviews that run one after another before a triage all reach it.
    requests = [requests, [`From ${step.id}:`, ...issues].join("\n")]
      .filter((part) => part !== null)
      .join("\n\n");
  } else if (step.report === "triage") {
    requests = null;
  }
  return { ...record, run, requests };
};

export type Next =
  | { readonly type: "step"; readonly step: string; readonly handoff: boolean }
  | { readonly type: "end" };

/** Where the run goes after `step` ended with `outcome`. */
export const nextStep = (record: RunRecord, step: AgentModeStep, outcome: string): Next => {
  const mode = record.run.mode;
  const success = agentStepOutcomes(step)[0];
  if (step.foreach === true && outcome === success && pendingPlanStep(record.run) !== undefined) {
    return { type: "step", step: step.id, handoff: false };
  }
  let target = step.routes[outcome] ?? AGENT_ROUTE_END;
  if (target === AGENT_ROUTE_RETURN) {
    const from = record.cameFrom === null ? undefined : stepOf(mode, record.cameFrom);
    // Back to a step that works through the plan while plan steps are left for it.
    if (from?.foreach === true && pendingPlanStep(record.run) !== undefined) {
      return { type: "step", step: from.id, handoff: true };
    }
    const fromSuccess = from === undefined ? undefined : agentStepOutcomes(from)[0];
    target =
      from === undefined || fromSuccess === undefined
        ? AGENT_ROUTE_END
        : (from.routes[fromSuccess] ?? AGENT_ROUTE_END);
  }
  if (target === AGENT_ROUTE_END || stepOf(mode, target) === undefined) return { type: "end" };
  return { type: "step", step: target, handoff: true };
};

/** The run with one more of a counted event. */
export const bumpCounter = (
  run: AgentModeRun,
  key: Exclude<keyof AgentModeRunCounters, "cycles">,
): AgentModeRun => {
  const counters = run.counters ?? EMPTY_AGENT_MODE_RUN_COUNTERS;
  return { ...run, counters: { ...counters, [key]: counters[key] + 1 } };
};

/**
 * Whether following `outcome` out of `step` sends work back: failed tests, requested changes,
 * a blocked step. A triage's outcomes are decisions, not failures, so they never count, and
 * neither does an outcome that goes where success goes.
 */
export const isCycle = (step: AgentModeStep, outcome: string): boolean => {
  const success = agentStepOutcomes(step)[0];
  return (
    step.report !== "triage" &&
    outcome !== success &&
    (success === undefined || step.routes[outcome] !== step.routes[success])
  );
};

/** The record after moving from `from` to `to`, and the limit that move broke, if any. */
export const move = (
  record: RunRecord,
  from: string,
  to: string,
  handoff: boolean,
  cycle = false,
): { readonly record: RunRecord; readonly limit: string | null } => {
  const counted = record.run.counters ?? EMPTY_AGENT_MODE_RUN_COUNTERS;
  const run =
    handoff && cycle
      ? {
          ...record.run,
          counters: {
            ...counted,
            cycles: {
              ...counted.cycles,
              [`${from}->${to}`]: (counted.cycles[`${from}->${to}`] ?? 0) + 1,
            },
          },
        }
      : record.run;
  const visits = { ...run.visits, [to]: (run.visits[to] ?? 0) + 1 };
  if (!handoff) {
    return { record: { ...record, run: { ...run, current: to, visits } }, limit: null };
  }
  const edge = `${from}->${to}`;
  const edges = { ...run.edges, [edge]: (run.edges[edge] ?? 0) + 1 };
  const handoffs = run.handoffs + 1;
  const edgeLimit = run.mode.limits.maxEdges[edge];
  const limit =
    edgeLimit !== undefined && edges[edge]! > edgeLimit
      ? `${edge} happened ${edges[edge]} times (limit ${edgeLimit}).`
      : handoffs > run.mode.limits.maxHandoffs
        ? `The work changed hands ${handoffs} times (limit ${run.mode.limits.maxHandoffs}).`
        : null;
  return {
    record: {
      ...record,
      cameFrom: from === to ? record.cameFrom : from,
      run: { ...run, current: to, visits, edges, handoffs },
    },
    limit,
  };
};

/**
 * The record of a run that ended, going through its flow again from the start for what the user
 * asked next. The plan and history stay as the round's context; loop counts start again.
 */
export const startRound = (
  record: RunRecord,
  followUp: { readonly messageId: string; readonly text: string; readonly at: string },
): RunRecord => {
  const run = record.run;
  const start = run.mode.start;
  return {
    ...record,
    cameFrom: null,
    planStep: null,
    seq: record.seq + 1,
    turn: null,
    note: null,
    testOutput: null,
    held: null,
    requests: null,
    run: {
      ...run,
      followUps: [...(run.followUps ?? []), followUp],
      status: "running",
      detail: null,
      waiting: null,
      current: start,
      visits: { ...run.visits, [start]: (run.visits[start] ?? 0) + 1 },
      edges: {},
      handoffs: 0,
    },
  };
};
