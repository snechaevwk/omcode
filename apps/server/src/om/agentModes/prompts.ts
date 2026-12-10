// What each step's role is told, and the JSON Schema its report must fit. Roles see each other's
// reports, not each other's transcripts, so every prompt carries the run's shared context.
import {
  type AgentModeStep,
  type AgentPlanStep,
  type AgentRole,
  agentStepOutcomes,
} from "@t3tools/contracts";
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
    checkout: {
      type: "string",
      description:
        "The path of the plan checkout this step changes. Leave it out when the plan has none or one.",
    },
  },
} as const;

const checkoutsSchema = {
  type: "array",
  description:
    "Only when the changes belong in other repositories than this thread's checkout: the checkout you prepared in each, the way your own rules say (such as a new worktree or workspace on a task branch). The whole run then works in these instead of this thread's checkout.",
  items: {
    type: "object",
    required: ["path"],
    properties: {
      path: { type: "string", description: "Absolute path of the checkout." },
      testCommand: {
        type: "string",
        description: "Command that runs the relevant tests there, if the repository has them.",
      },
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
          description:
            "Command that runs the relevant tests in this thread's checkout, if the project has them.",
        },
        checkouts: checkoutsSchema,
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

/** The lead thread's checkout; unknown while a new worktree is still being made. */
export interface RunCheckout {
  readonly path: string | null;
  readonly branch: string | null;
}

/** A checkout the run makes its changes in, and the tests that check them there. */
export interface WorkCheckout extends RunCheckout {
  readonly testCommand: string | null;
}

/** The plan's checkouts when it named any, otherwise the lead thread's own. */
export const workCheckouts = (
  record: RunRecord,
  thread: RunCheckout | null,
): ReadonlyArray<WorkCheckout> => {
  const plan = record.run.plan;
  if (plan?.checkouts !== undefined && plan.checkouts.length > 0) {
    return plan.checkouts.map((checkout) => ({ ...checkout, branch: null }));
  }
  return [
    {
      path: thread?.path ?? null,
      branch: thread?.branch ?? null,
      testCommand: plan?.testCommand ?? null,
    },
  ];
};

const where = (checkout: RunCheckout | null): string =>
  checkout?.path
    ? `\`${checkout.path}\`${checkout.branch ? ` (branch \`${checkout.branch}\`)` : ""}`
    : "this thread's checkout";

const checkoutList = (checkouts: ReadonlyArray<WorkCheckout>): string =>
  checkouts
    .map(
      (checkout) =>
        `- ${where(checkout)}${checkout.testCommand ? `, tests: \`${checkout.testCommand}\`` : ""}`,
    )
    .join("\n");

/** Where a plan step's changes go: the checkout it names, or the run's first. */
const planStepCheckout = (
  planStep: AgentPlanStep,
  checkouts: ReadonlyArray<WorkCheckout>,
): WorkCheckout | undefined =>
  checkouts.find((checkout) => checkout.path === planStep.checkout) ?? checkouts[0];

/**
 * Every role changes only the run's checkouts: the next role reviews them and the test step runs
 * in them. Agents with their own branch or workspace habits otherwise work somewhere else.
 */
const checkoutRule = (
  record: RunRecord,
  step: AgentModeStep,
  thread: RunCheckout | null,
): string => {
  const plan = record.run.plan;
  const named = plan?.checkouts !== undefined && plan.checkouts.length > 0;
  const lines = named
    ? [
        `## Checkouts\nThe plan set up the checkouts this run changes:\n${checkoutList(workCheckouts(record, thread))}`,
        "The other roles review them and the run's tests run in them. Read anything you need, but change files only there.",
      ]
    : [
        `## Checkout\nThe run's checkout is ${where(thread)}, unless the plan sets up others in other repositories. Read anything you need, other repositories included, but change files only in the run's checkouts: the other roles review them and the run's tests run in them.`,
      ];
  lines.push(
    "Do not create or move to other worktrees, workspaces or clones, do not switch branches, and do not commit or push.",
  );
  if (!named && step.report === "plan") {
    lines.push(
      "If the changes belong in other repositories, find them, prepare a checkout in each the way your own rules say, and list them in your plan's `checkouts`; preparing them is the one change you make. Name each step's `checkout` when there are several.",
    );
  } else if (!named) {
    lines.push(
      "If the changes belong in another repository, name it and where in your report, so the plan can set up a checkout there.",
    );
  }
  lines.push(
    record.run.mode.steps.some((candidate) => candidate.action === "open_pr")
      ? "The run commits and opens the pull requests at the end."
      : "The changes stay uncommitted for the user to review.",
  );
  return lines.join(" ");
};

const BUILTIN_ASK: Record<string, string> = {
  plan: "Write the implementation plan for the task. Each step must be small and independently verifiable.",
  work: "Do the plan step below. Report `done` when it is complete and its checks pass, or `blocked` with the reason.",
  verdict:
    "Review the current uncommitted changes in the run's checkouts. Report `pass`, or `changes` with concrete issues and evidence.",
  triage:
    "Decide on the requests below. Accept or reject each with a reason. If you accept any, report `revise` with new plan steps that address them; otherwise report `proceed`.",
};

/** What the user asked after the run ended; the latest one is what this round of the flow does. */
const followUpSection = (
  followUps: ReadonlyArray<{ readonly text: string }>,
): ReadonlyArray<string> => {
  const latest = followUps.at(-1);
  if (latest === undefined) return [];
  const earlier = followUps
    .slice(0, -1)
    .map(
      (followUp) =>
        `- ${followUp.text.length > 300 ? `${followUp.text.slice(0, 300)}…` : followUp.text}`,
    );
  return [
    [
      `## Follow-up\nThe run already went through the flow once. The user then asked for this in their thread, and this round of the run does it:\n\n${latest.text}`,
      "The task, the plan and what happened so far are its context. Where they disagree, the follow-up wins.",
      ...(earlier.length > 0 ? [`Earlier follow-ups, already done:\n${earlier.join("\n")}`] : []),
    ].join("\n\n"),
  ];
};

/** The prompt for one turn of `step`, by `role`, in the run `record`. */
export const stepPrompt = (
  record: RunRecord,
  step: AgentModeStep,
  role: AgentRole,
  thread: RunCheckout | null = null,
): string => {
  const run = record.run;
  const parts: Array<string> = [];
  if (role.instructions.trim() !== "") parts.push(role.instructions.trim(), "---");
  parts.push(
    `You are the **${role.name}** in the "${run.mode.name}" agent mode. Roles hand work to each other through structured reports.`,
    `## Task\n${run.task}`,
    ...followUpSection(run.followUps ?? []),
    checkoutRule(record, step, thread),
    // Without this the turn's output note ("a program reads the result") makes replies one line.
    "## Your reply\nA program reads the report you submit, but a person reads this thread. Before you submit, write the report in your reply as Markdown so both say the same: the summary first, then every detail the report carries, such as the plan steps with their instructions, the issues with their evidence and locations, the requests you accepted and rejected with reasons, or your blocker.",
  );
  // The lead works in the user's own thread, where a step's reply reads like the outcome.
  if (stepOf(run.mode, run.mode.start)?.role === role.id) {
    parts.push(
      "The user follows the run in this thread. Your reply is one step, not the run's result: end it by saying what happens next (for example, that the plan goes to the next role). The run's result is written here when it ends.",
    );
  }
  if (run.plan !== null) {
    const steps = run.plan.steps.map(
      (planStep) =>
        `- [${planStep.status}] ${planStep.id}: ${planStep.title}${planStep.checkout ? ` (in \`${planStep.checkout}\`)` : ""}`,
    );
    parts.push(`## Plan\n${run.plan.summary}\n${steps.join("\n")}`);
    if (run.plan.testCommand && run.plan.checkouts === undefined)
      parts.push(`Tests: \`${run.plan.testCommand}\``);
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
      const checkout = planStepCheckout(planStep, workCheckouts(record, thread));
      ask.push(
        `### Plan step ${planStep.id}: ${planStep.title}\nWork in ${where(checkout ?? null)}.\n\n${planStep.instructions}`,
      );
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
  "- the files changed, from `git status` and `git diff --stat` in each checkout below (or that none changed)",
  "- how it was checked: test results and what the reviews found",
  "- anything left open: blocked steps, rejected requests, follow-ups",
  "- a final **Links** section: any pull request this run opened, or the pushed branch link where only the branch could be published, then every line under Role threads and Pull requests below as is. Role thread lines are Markdown links that open in this app, so keep the `[label](...)` form.",
].join("\n");

const runFacts = (record: RunRecord, links: RunLinks, thread: RunCheckout | null): string => {
  const history = record.run.history.map(
    (entry) =>
      `- ${entry.step} (${entry.by}) -> ${entry.outcome}: ${entry.summary.length > 300 ? `${entry.summary.slice(0, 300)}…` : entry.summary}`,
  );
  const parts = [
    `## Checkouts\nThe run worked in:\n${checkoutList(workCheckouts(record, thread))}`,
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

/**
 * Agents with careful publishing rules otherwise stop at "the PR tools target another checkout"
 * and publish nothing, so the step says why each checkout is safe to publish from itself.
 */
export const openPullRequestPrompt = (
  record: RunRecord,
  links: RunLinks,
  thread: RunCheckout | null,
): string =>
  [
    `The "${record.run.mode.name}" run is done, and its changes are uncommitted in the checkouts below. Publishing them is the last step of the run, and it is required: the user started this run to get a pull request for each repository it changed, so do it now without asking again. It is your job even if your role does not otherwise change files.`,
    [
      "For each checkout below that has changes, working inside that checkout:",
      "1. If it is on its default branch, create a branch for this task there.",
      "2. Commit all its changes with a clear message, and push the branch.",
      `3. Open a pull request for that branch. Your pull request tools only reach this thread's own checkout (${where(thread)}). For any other checkout, run the forge's command line inside it, such as \`gh pr create\`, or the publishing command your own rules name. A command run inside a checkout publishes exactly that repository and branch, so this is not publishing from the wrong place.`,
      "4. If the pull request cannot be opened, still push the branch and give its link, or a link that opens a pull request for it, and say what stopped you. Only if even pushing fails, say why and leave the commit in place.",
      "In each description: what changed and why, the plan, and what happened below.",
    ].join("\n"),
    `Then: ${RESULT_ASK}`,
    runFacts(record, links, thread),
  ].join("\n\n");

/** The last turn of a finished run: the lead tells the user how it went. */
export const wrapUpPrompt = (
  record: RunRecord,
  links: RunLinks,
  thread: RunCheckout | null,
): string =>
  [
    `The "${record.run.mode.name}" run is finished. Do not change files, publish anything or redo any work.`,
    RESULT_ASK,
    runFacts(record, links, thread),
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
        ...report.steps.map(
          (step) =>
            `- ${step.id}: ${step.title}${step.checkout ? ` (in ${step.checkout})` : ""}\n  ${step.instructions}`,
        ),
      ].join("\n"),
    );
  }
  if (report.testCommand) parts.push(`Tests: ${report.testCommand}`);
  if (report.checkouts !== undefined && report.checkouts.length > 0) {
    parts.push(
      [
        "Checkouts:",
        ...report.checkouts.map(
          (checkout) =>
            `- ${checkout.path}${checkout.testCommand ? ` (tests: ${checkout.testCommand})` : ""}`,
        ),
      ].join("\n"),
    );
  }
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
        ...report.newSteps.map(
          (step) =>
            `- ${step.id}: ${step.title}${step.checkout ? ` (in ${step.checkout})` : ""}\n  ${step.instructions}`,
        ),
      ].join("\n"),
    );
  }
  if (extra.testOutput) parts.push(`Output (end):\n${extra.testOutput}`);
  return parts.length === 0 ? undefined : parts.join("\n\n");
};
