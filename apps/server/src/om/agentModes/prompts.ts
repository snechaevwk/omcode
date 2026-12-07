// What each step's role is told, and the JSON Schema its report must fit. Roles see each other's
// reports, not each other's transcripts, so every prompt carries the run's shared context.
import { type AgentModeStep, type AgentRole, agentStepOutcomes } from "@t3tools/contracts";
import type * as Schema from "effect/Schema";

import { type AgentReport, pendingPlanStep, type RunRecord, stepOf } from "./flow.ts";

type JsonSchema = Readonly<Record<string, Schema.Json>>;

const planStepSchema = {
  type: "object",
  required: ["id", "title", "instructions"],
  properties: {
    id: { type: "string", description: "Short unique id, such as s1." },
    title: { type: "string" },
    instructions: {
      type: "string",
      description: "What to change and how, with the files and the checks that prove it is done.",
    },
  },
} as const;

const issuesSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["title", "detail"],
    properties: {
      title: { type: "string" },
      detail: { type: "string" },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
      location: { type: "string", description: "file:line when known." },
    },
  },
} as const;

const blockerSchema = {
  type: "string",
  description:
    "Only for what no role in this run can get past: the work is outside this checkout, access is missing, or a decision only the user can make. Say what the user needs to do. The run stops until they answer. Leave it out for problems the next role can fix.",
} as const;

/** The report a step must submit. */
export const reportSchema = (step: AgentModeStep): JsonSchema => {
  const outcome = { type: "string", enum: [...agentStepOutcomes(step)] };
  const summary = { type: "string", description: "What you did or found, in a few sentences." };
  const report = (required: ReadonlyArray<string>, properties: JsonSchema): JsonSchema => ({
    type: "object",
    required: ["outcome", "summary", ...required],
    properties: { outcome, summary, ...properties, blocker: blockerSchema },
  });
  switch (step.report) {
    case "plan":
      return report(["steps"], {
        summary: { type: "string", description: "The chosen approach and why." },
        steps: { type: "array", items: planStepSchema },
        testCommand: {
          type: "string",
          description: "Command that runs the relevant tests, if the project has them.",
        },
      });
    case "verdict":
      return report([], { issues: issuesSchema });
    case "triage":
      return report([], {
        outcome: {
          ...outcome,
          description: "revise: new steps for the implementer. proceed: continue without changes.",
        },
        accepted: { type: "array", items: { type: "string" } },
        rejected: {
          type: "array",
          items: {
            type: "object",
            required: ["issue", "reason"],
            properties: { issue: { type: "string" }, reason: { type: "string" } },
          },
        },
        newSteps: { type: "array", items: planStepSchema },
      });
    default:
      return report([], {});
  }
};

/** The checkout the run's threads share; unknown while a new worktree is still being made. */
export interface RunCheckout {
  readonly path: string | null;
  readonly branch: string | null;
}

const where = (checkout: RunCheckout | null): string =>
  checkout?.path
    ? `\`${checkout.path}\`${checkout.branch ? ` (branch \`${checkout.branch}\`)` : ""}`
    : "this thread's checkout";

/**
 * Roles must not leave the shared checkout: the next role reviews it and the test step runs in
 * it. Agents with their own branch or workspace habits otherwise commit elsewhere.
 */
const checkoutRule = (record: RunRecord, checkout: RunCheckout | null): string => {
  const opensPullRequest = record.run.mode.steps.some((step) => step.action === "open_pr");
  return [
    `## Checkout\nEvery role in this run works in one checkout: ${where(checkout)}. The other roles review it and the run's tests run in it, so work only there.`,
    "Do not create or move to another worktree, workspace or clone, do not switch branches, and do not commit or push.",
    "If the task needs changes outside this checkout, do not plan or work around it: report it as your `blocker`, and the run stops for the user.",
    opensPullRequest
      ? "The run commits and opens the pull request at the end."
      : "The changes stay uncommitted for the user to review.",
  ].join(" ");
};

const BUILTIN_ASK: Record<string, string> = {
  plan: "Write the implementation plan for the task. Each step must be small and independently verifiable.",
  work: "Do the plan step below. Report `done` when it is complete and its checks pass, or `blocked` with the reason.",
  verdict:
    "Review the current uncommitted changes. Report `pass`, or `changes` with concrete issues and evidence.",
  triage:
    "Decide on the requests below. Accept or reject each with a reason. If you accept any, report `revise` with new plan steps that address them; otherwise report `proceed`.",
};

/** The prompt for one turn of `step`, by `role`, in the run `record`. */
export const stepPrompt = (
  record: RunRecord,
  step: AgentModeStep,
  role: AgentRole,
  checkout: RunCheckout | null = null,
): string => {
  const run = record.run;
  const parts: Array<string> = [];
  if (role.instructions.trim() !== "") parts.push(role.instructions.trim(), "---");
  parts.push(
    `You are the **${role.name}** in the "${run.mode.name}" agent mode. Roles hand work to each other through structured reports.`,
    `## Task\n${run.task}`,
    checkoutRule(record, checkout),
  );
  // The lead works in the user's own thread, where a step's reply reads like the outcome.
  if (stepOf(run.mode, run.mode.start)?.role === role.id) {
    parts.push(
      "The user follows the run in this thread. Your reply is one step, not the run's result: end it by saying what happens next (for example, that the plan goes to the next role). The run's result is written here when it ends.",
    );
  }
  if (run.plan !== null) {
    const steps = run.plan.steps.map(
      (planStep) => `- [${planStep.status}] ${planStep.id}: ${planStep.title}`,
    );
    parts.push(`## Plan\n${run.plan.summary}\n${steps.join("\n")}`);
    if (run.plan.testCommand) parts.push(`Tests: \`${run.plan.testCommand}\``);
  }
  if (run.history.length > 0) {
    const lines = run.history
      .slice(-12)
      .map((entry) => `- ${entry.step} (${entry.by}) -> ${entry.outcome}: ${entry.summary}`);
    parts.push(`## What happened so far\n${lines.join("\n")}`);
  }
  const ask = [`## Your step: ${step.id}`];
  if (step.report !== undefined && step.report !== "custom") ask.push(BUILTIN_ASK[step.report]!);
  if (step.report === "custom") {
    ask.push(`End with one of these outcomes: ${agentStepOutcomes(step).join(", ")}.`);
  }
  if (step.foreach === true && record.planStep !== null) {
    const planStep = run.plan?.steps.find((candidate) => candidate.id === record.planStep);
    if (planStep !== undefined) {
      ask.push(`### Plan step ${planStep.id}: ${planStep.title}\n${planStep.instructions}`);
    }
  }
  if (step.report === "triage" && record.requests !== null)
    ask.push(`### Requests\n${record.requests}`);
  if (step.report === "triage" && record.testOutput !== null) {
    ask.push(`### Test output (end)\n\`\`\`\n${record.testOutput}\n\`\`\``);
  }
  if (step.prompt !== undefined && step.prompt.trim() !== "") ask.push(step.prompt.trim());
  parts.push(ask.join("\n\n"));
  if (record.note !== null) {
    parts.push(
      `## Note from the user\n${record.note}\n\nFollow this note. It overrides earlier instructions where they conflict.`,
    );
  }
  return parts.join("\n\n");
};

export const reportAgainPrompt =
  "Your turn ended without an accepted report. Do not redo the work: call `t3_submit_output` now with the report of what you did.";

/** Where the run's work can be read: its role threads and any pull requests they linked. */
export interface RunLinks {
  readonly threads: ReadonlyArray<string>;
  readonly pullRequests: ReadonlyArray<string>;
}

const RESULT_ASK = [
  "Write the result for the user in this thread. It is the first thing they read about this run, so make it complete:",
  "- what was done and how it ended, in a few sentences",
  "- the files changed, from `git status` and `git diff --stat` in this checkout (or that none changed)",
  "- how it was checked: test results and what the reviews found",
  "- anything left open: blocked steps, rejected requests, follow-ups",
  "- a final **Links** section: copy every line under Role threads and Pull requests below as is. They are Markdown links that open in this app, so keep the `[label](...)` form.",
].join("\n");

const runFacts = (record: RunRecord, links: RunLinks, checkout: RunCheckout | null): string => {
  const history = record.run.history.map(
    (entry) =>
      `- ${entry.step} (${entry.by}) -> ${entry.outcome}: ${entry.summary.length > 300 ? `${entry.summary.slice(0, 300)}…` : entry.summary}`,
  );
  const parts = [
    `## Checkout\nThe run worked in ${where(checkout)}.`,
    `## What happened\n${history.join("\n")}`,
  ];
  if (links.threads.length > 0)
    parts.push(`## Role threads\n${links.threads.map((link) => `- ${link}`).join("\n")}`);
  parts.push(
    links.pullRequests.length > 0
      ? `## Pull requests\n${links.pullRequests.map((url) => `- ${url}`).join("\n")}`
      : "## Pull requests\nNone linked to this run's threads.",
  );
  return parts.join("\n\n");
};

export const openPullRequestPrompt = (
  record: RunRecord,
  links: RunLinks,
  checkout: RunCheckout | null,
): string =>
  [
    `The "${record.run.mode.name}" run is done, and its changes are uncommitted in ${where(checkout)}. Publish them from there: if it is on the default branch, create a branch for this task in it first. Commit all changes, push, and open a pull request (use the pull request tools you have). In its description: what changed and why, the plan, and what happened below.`,
    `Once the pull request is open: ${RESULT_ASK}`,
    runFacts(record, links, checkout),
  ].join("\n\n");

/** The last turn of a finished run: the lead tells the user how it went. */
export const wrapUpPrompt = (
  record: RunRecord,
  links: RunLinks,
  checkout: RunCheckout | null,
): string =>
  [
    `The "${record.run.mode.name}" run is finished. Do not change files or redo any work.`,
    RESULT_ASK,
    runFacts(record, links, checkout),
  ].join("\n\n");

/** Next plan step for a `foreach` step, if any is pending. */
export const nextPlanStepId = (record: RunRecord): string | null =>
  pendingPlanStep(record.run)?.id ?? null;

/** The parts of a report beyond its summary, as text a person reads in the run panel. */
export const reportDetails = (
  report: AgentReport,
  extra: { readonly planStep?: string; readonly testOutput?: string | null } = {},
): string | undefined => {
  const parts: Array<string> = [];
  if (report.blocker) parts.push(`Blocker: ${report.blocker}`);
  if (extra.planStep !== undefined) parts.push(`Plan step ${extra.planStep}`);
  if (report.steps !== undefined && report.steps.length > 0) {
    parts.push(
      [
        "Plan:",
        ...report.steps.map((step) => `- ${step.id}: ${step.title}\n  ${step.instructions}`),
      ].join("\n"),
    );
  }
  if (report.testCommand) parts.push(`Tests: ${report.testCommand}`);
  if (report.issues !== undefined && report.issues.length > 0) {
    parts.push(
      [
        "Issues:",
        ...report.issues.map(
          (issue) =>
            `- ${issue.title}${issue.severity ? ` (${issue.severity})` : ""}${issue.location ? ` at ${issue.location}` : ""}: ${issue.detail}`,
        ),
      ].join("\n"),
    );
  }
  if (report.accepted !== undefined && report.accepted.length > 0) {
    parts.push(["Accepted:", ...report.accepted.map((title) => `- ${title}`)].join("\n"));
  }
  if (report.rejected !== undefined && report.rejected.length > 0) {
    parts.push(
      ["Rejected:", ...report.rejected.map((entry) => `- ${entry.issue}: ${entry.reason}`)].join(
        "\n",
      ),
    );
  }
  if (report.newSteps !== undefined && report.newSteps.length > 0) {
    parts.push(
      [
        "New plan steps:",
        ...report.newSteps.map((step) => `- ${step.id}: ${step.title}\n  ${step.instructions}`),
      ].join("\n"),
    );
  }
  if (extra.testOutput) parts.push(`Output (end):\n${extra.testOutput}`);
  return parts.length === 0 ? undefined : parts.join("\n\n");
};
