import {
  agentModeRoles,
  agentModeRoleThreadId,
  agentModeRunIdOf,
  validateAgentMode,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyReport,
  bumpCounter,
  isCycle,
  move,
  nextStep,
  type RunRecord,
  startRound,
  stepOf,
} from "./flow.ts";
import { BUILTIN_MODES, BUILTIN_ROLES } from "./presets.ts";
import {
  openPullRequestPrompt,
  reportDetails,
  reportSchema,
  stepPrompt,
  workCheckouts,
  wrapUpPrompt,
} from "./prompts.ts";
import { sumUsage } from "./runUsage.ts";

const team = BUILTIN_MODES.find((mode) => mode.id === "team")!;

const recordFor = (overrides: Partial<RunRecord> = {}): RunRecord => ({
  run: {
    runId: "thread-1",
    projectId: "project-1",
    mode: team,
    roles: [...BUILTIN_ROLES],
    task: "Add rate limiting to /login",
    status: "running",
    detail: null,
    waiting: null,
    current: "plan",
    plan: null,
    history: [],
    visits: { plan: 1 },
    edges: {},
    handoffs: 0,
    roleThreads: {},
    startedAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
  },
  cameFrom: null,
  planStep: null,
  seq: 1,
  turn: null,
  note: null,
  testOutput: null,
  held: null,
  requests: null,
  ...overrides,
});

const step = (id: string) => stepOf(team, id)!;

describe("agent mode flow", () => {
  it("ships presets that validate", () => {
    for (const mode of BUILTIN_MODES) expect(validateAgentMode(mode, BUILTIN_ROLES)).toEqual([]);
  });

  it("lists a mode's roles in the order its flow reaches them", () => {
    const roleIds = (id: string) =>
      agentModeRoles(
        BUILTIN_MODES.find((mode) => mode.id === id)!,
        BUILTIN_ROLES,
      ).map((role) => role.id);
    expect(roleIds("bugfix")).toEqual(["investigator", "implementer", "qa"]);
    expect(roleIds("team")).toEqual(["architect", "implementer", "qa", "security"]);
    expect(roleIds("review")).toEqual(["qa", "security", "architect"]);
  });

  it("reports unreachable steps and routes to missing steps", () => {
    const broken = {
      ...team,
      steps: team.steps.map((candidate) =>
        candidate.id === "plan" ? { ...candidate, routes: { planned: "nowhere" } } : candidate,
      ),
    };
    const messages = validateAgentMode(broken, BUILTIN_ROLES).map((problem) => problem.message);
    expect(messages).toContain('"planned" goes to a missing step "nowhere".');
    expect(messages).toContain("No route leads to this step.");
  });

  it("turns a plan report into pending plan steps and repeats foreach steps", () => {
    let record = applyReport(recordFor(), step("plan"), {
      outcome: "planned",
      summary: "Two steps.",
      steps: [
        { id: "s1", title: "One", instructions: "Do one." },
        { id: "s2", title: "Two", instructions: "Do two." },
      ],
      testCommand: "pnpm test",
    });
    expect(record.run.plan?.steps.map((planStep) => planStep.status)).toEqual([
      "pending",
      "pending",
    ]);
    expect(nextStep(record, step("plan"), "planned")).toEqual({
      type: "step",
      step: "implement",
      handoff: true,
    });

    record = applyReport({ ...record, planStep: "s1" }, step("implement"), {
      outcome: "done",
      summary: "One done.",
    });
    expect(nextStep(record, step("implement"), "done")).toEqual({
      type: "step",
      step: "implement",
      handoff: false,
    });

    record = applyReport({ ...record, planStep: "s2" }, step("implement"), {
      outcome: "done",
      summary: "Two done.",
    });
    expect(nextStep(record, step("implement"), "done")).toEqual({
      type: "step",
      step: "tests",
      handoff: true,
    });
  });

  it("returns from triage to the success route of the step that asked", () => {
    const record = recordFor({ cameFrom: "qa" });
    expect(nextStep(record, step("review"), "proceed")).toEqual({
      type: "step",
      step: "security",
      handoff: true,
    });
  });

  it("keeps a blocked plan step blocked and goes back for the steps left after triage", () => {
    const plan = {
      summary: "",
      testCommand: null,
      steps: [
        { id: "s1", title: "One", instructions: "", status: "pending" as const },
        { id: "s2", title: "Two", instructions: "", status: "pending" as const },
      ],
    };
    let record = applyReport(
      recordFor({ planStep: "s1", run: { ...recordFor().run, plan } }),
      step("implement"),
      { outcome: "blocked", summary: "Cannot." },
    );
    record = { ...record, cameFrom: "implement" };
    expect(nextStep(record, step("review"), "proceed")).toEqual({
      type: "step",
      step: "implement",
      handoff: true,
    });

    record = applyReport(record, step("review"), {
      outcome: "revise",
      summary: "Another way.",
      newSteps: [{ id: "s3", title: "Three", instructions: "" }],
    });
    expect(record.run.plan?.steps.map((planStep) => planStep.status)).toEqual([
      "blocked",
      "pending",
      "pending",
    ]);
  });

  it("offers every report a blocker", () => {
    for (const candidate of team.steps.filter((entry) => entry.kind === "agent")) {
      expect(Object.keys(reportSchema(candidate).properties as object)).toContain("blocker");
    }
    expect(
      reportDetails({ outcome: "planned", summary: "", blocker: "Fix is in another repo." }),
    ).toContain("Blocker: Fix is in another repo.");
  });

  it("adds triage steps to the plan and carries review requests into the prompt", () => {
    let record = recordFor({
      run: {
        ...recordFor().run,
        plan: {
          summary: "",
          testCommand: null,
          steps: [{ id: "s1", title: "One", instructions: "", status: "done" }],
        },
      },
    });
    record = applyReport(record, step("qa"), {
      outcome: "changes",
      summary: "Missing a test.",
      issues: [{ title: "No test", detail: "Nothing covers the limit.", location: "login.ts:4" }],
    });
    expect(stepPrompt(record, step("review"), BUILTIN_ROLES[0]!)).toContain(
      "No test at login.ts:4",
    );
    record = applyReport(record, step("review"), {
      outcome: "revise",
      summary: "Add the test.",
      newSteps: [{ id: "s1", title: "Test", instructions: "Add it." }],
    });
    expect(record.run.plan?.steps.map((planStep) => [planStep.id, planStep.status])).toEqual([
      ["s1", "done"],
      ["s1-2", "pending"],
    ]);
    expect(record.requests).toBeNull();
  });

  it("stops at an edge limit", () => {
    let record = recordFor();
    for (let time = 1; time <= 3; time += 1) {
      const moved = move(record, "qa", "review", true);
      expect(moved.limit).toBeNull();
      record = moved.record;
    }
    expect(move(record, "qa", "review", true).limit).toBe("qa->review happened 4 times (limit 3).");
    expect(record.cameFrom).toBe("qa");
  });

  it("hands every review's requests to the sort in a review run, and changes nothing", () => {
    const review = BUILTIN_MODES.find((mode) => mode.id === "review")!;
    const at = (id: string) => stepOf(review, id)!;
    let record = recordFor({ run: { ...recordFor().run, mode: review, current: "qa" } });
    record = applyReport(record, at("qa"), {
      outcome: "changes",
      summary: "One bug.",
      issues: [{ title: "Off by one", detail: "Skips the last item.", location: "list.ts:9" }],
    });
    expect(isCycle(at("qa"), "changes")).toBe(false);
    expect(nextStep(record, at("qa"), "changes")).toEqual({
      type: "step",
      step: "security",
      handoff: true,
    });
    record = applyReport(record, at("security"), {
      outcome: "changes",
      summary: "One finding.",
      issues: [{ title: "Token logged", detail: "Leaks the token.", severity: "high" }],
    });
    const prompt = stepPrompt(record, at("sort"), BUILTIN_ROLES[0]!);
    expect(prompt).toContain("From qa:\n- Off by one at list.ts:9: Skips the last item.");
    expect(prompt).toContain("From security:\n- Token logged (high): Leaks the token.");
    record = applyReport(record, at("sort"), {
      outcome: "revise",
      summary: "Fix both.",
      newSteps: [{ id: "s1", title: "Fix the loop", instructions: "Use <=." }],
    });
    expect(record.run.plan).toBeNull();
    expect(nextStep(record, at("sort"), "revise")).toEqual({ type: "end" });
  });

  it("ends the run on `end` routes", () => {
    const investigate = BUILTIN_MODES.find((mode) => mode.id === "investigate")!;
    expect(
      nextStep(
        recordFor({ run: { ...recordFor().run, mode: investigate } }),
        stepOf(investigate, "investigate")!,
        "answered",
      ),
    ).toEqual({ type: "end" });
  });

  it("ends every built-in mode that changes code with a pull request", () => {
    for (const mode of BUILTIN_MODES.filter((candidate) =>
      candidate.steps.some((entry) => entry.role === "implementer"),
    )) {
      expect(mode.steps.some((entry) => entry.action === "open_pr")).toBe(true);
    }
    const prompt = openPullRequestPrompt(
      recordFor({
        run: {
          ...recordFor().run,
          plan: {
            summary: "",
            testCommand: null,
            steps: [],
            checkouts: [{ path: "/ws/lib-a", testCommand: null }],
          },
        },
      }),
      { threads: [], pullRequests: [] },
      { path: "/hub", branch: "master" },
    );
    expect(prompt).toContain("it is required");
    expect(prompt).toContain("- `/ws/lib-a`");
    expect(prompt).toContain("only reach this thread's own checkout (`/hub` (branch `master`))");
    expect(prompt).toContain("`gh pr create`");
    expect(prompt).toContain("still push the branch and give its link");
  });
});

describe("run threads", () => {
  it("finds the run from a lead thread or a role thread", () => {
    expect(agentModeRunIdOf("thread-1")).toBe("thread-1");
    expect(agentModeRunIdOf(agentModeRoleThreadId("thread-1", "qa"))).toBe("thread-1");
  });

  it("gives the lead what happened and the links to pass on", () => {
    const record = recordFor({
      run: {
        ...recordFor().run,
        history: [
          {
            step: "implement",
            by: "Implementer",
            outcome: "done",
            summary: "Added the limiter.",
            threadId: "om-agent-mode:thread-1:implementer",
            at: "2026-12-03T00:01:00.000Z",
          },
        ],
      },
    });
    const prompt = wrapUpPrompt(
      record,
      {
        threads: [
          "[Team · Implementer](t3-thread://v2/environment/env/om-agent-mode:thread-1:implementer)",
        ],
        pullRequests: ["https://github.com/acme/app/pull/7"],
      },
      { path: "/repo", branch: "main" },
    );
    expect(prompt).toContain("The run worked in:\n- `/repo` (branch `main`)");
    expect(prompt).toContain("- implement (Implementer) -> done: Added the limiter.");
    expect(prompt).toContain("## Role threads\n- [Team · Implementer]");
    expect(prompt).toContain("## Pull requests\n- https://github.com/acme/app/pull/7");
    expect(prompt).toContain("Do not change files");
  });
});

describe("step prompts", () => {
  it("keeps changes in the run's checkouts and tells the lead its reply is not the result", () => {
    const checkout = { path: "/repo", branch: "main" };
    const implement = stepPrompt(recordFor(), step("implement"), BUILTIN_ROLES[1]!, checkout);
    expect(implement).toContain(
      "The run's checkout is `/repo` (branch `main`), unless the plan sets up others",
    );
    expect(implement).toContain("do not commit or push");
    expect(implement).toContain("The run commits and opens the pull requests at the end.");
    expect(implement).not.toContain("Your reply is one step");
    expect(implement).toContain("Before you submit, write the report in your reply");
    const plan = stepPrompt(recordFor(), step("plan"), BUILTIN_ROLES[0]!);
    expect(plan).toContain("The run's checkout is this thread's checkout, unless");
    expect(plan).toContain("prepare a checkout in each the way your own rules say");
    expect(plan).toContain("Your reply is one step, not the run's result");
  });

  it("moves the whole run to the checkouts the plan set up in other repositories", () => {
    const thread = { path: "/hub", branch: "main" };
    const record = applyReport(recordFor(), step("plan"), {
      outcome: "planned",
      summary: "Fix both libraries.",
      testCommand: "hub-tests",
      checkouts: [
        { path: "/ws/lib-a", testCommand: "npm test" },
        { path: "/ws/lib-b", testCommand: null },
      ],
      steps: [
        { id: "s1", title: "Fix A", instructions: "Do A.", checkout: "/ws/lib-a" },
        { id: "s2", title: "Fix B", instructions: "Do B.", checkout: "/ws/lib-b" },
      ],
    });
    expect(workCheckouts(record, thread)).toEqual([
      { path: "/ws/lib-a", branch: null, testCommand: "npm test" },
      { path: "/ws/lib-b", branch: null, testCommand: null },
    ]);
    const implement = stepPrompt(
      { ...record, planStep: "s2" },
      step("implement"),
      BUILTIN_ROLES[1]!,
      thread,
    );
    expect(implement).toContain("- `/ws/lib-a`, tests: `npm test`\n- `/ws/lib-b`");
    expect(implement).toContain("### Plan step s2: Fix B\nWork in `/ws/lib-b`.");
    expect(implement).not.toContain("hub-tests");
    expect(workCheckouts(recordFor(), thread)).toEqual([{ ...thread, testCommand: null }]);
  });
});

describe("follow-ups", () => {
  it("runs an ended run's flow again from its start, keeping the plan and history", () => {
    const planned = applyReport(recordFor(), step("plan"), {
      outcome: "planned",
      summary: "Throttle by IP.",
      steps: [{ id: "s1", title: "Limiter", instructions: "Add it." }],
    });
    const ended: RunRecord = {
      ...planned,
      seq: 7,
      requests: "From review: too strict",
      run: {
        ...planned.run,
        status: "completed",
        detail: "Finished.",
        current: null,
        visits: { plan: 1, implement: 2 },
        edges: { "plan->implement": 1 },
        handoffs: 4,
        history: [
          {
            step: "plan",
            by: "Architect",
            outcome: "planned",
            summary: "Throttle by IP.",
            threadId: "thread-1",
            at: "2026-12-03T00:01:00.000Z",
          },
        ],
      },
    };
    const round = startRound(ended, {
      messageId: "m-2",
      text: "Also limit by account",
      at: "2026-12-04T00:00:00.000Z",
    });
    expect(round.run).toMatchObject({
      status: "running",
      detail: null,
      current: "plan",
      visits: { plan: 2, implement: 2 },
      edges: {},
      handoffs: 0,
      plan: ended.run.plan,
      history: ended.run.history,
      followUps: [{ messageId: "m-2", text: "Also limit by account" }],
    });
    expect(round).toMatchObject({ seq: 8, turn: null, requests: null, planStep: null });

    const prompt = stepPrompt(round, step("plan"), BUILTIN_ROLES[0]!);
    expect(prompt).toContain("## Follow-up\nThe run already went through the flow once.");
    expect(prompt).toContain("Also limit by account");
    expect(prompt).toContain("- plan (Architect) -> planned: Throttle by IP.");
    expect(prompt).not.toContain("Earlier follow-ups");

    const again = startRound(
      { ...round, run: { ...round.run, status: "completed" } },
      { messageId: "m-3", text: "Log the blocks", at: "2026-12-05T00:00:00.000Z" },
    );
    const second = stepPrompt(again, step("plan"), BUILTIN_ROLES[0]!);
    expect(second).toContain("this round of the run does it:\n\nLog the blocks");
    expect(second).toContain("Earlier follow-ups, already done:\n- Also limit by account");
  });
});

describe("report details", () => {
  it("lists what a report carries beyond its summary", () => {
    expect(
      reportDetails(
        {
          outcome: "changes",
          summary: "One problem.",
          issues: [
            {
              title: "No test",
              detail: "Nothing covers it.",
              severity: "high",
              location: "a.ts:1",
            },
          ],
        },
        { planStep: "s1: One" },
      ),
    ).toBe("Plan step s1: One\n\nIssues:\n- No test (high) at a.ts:1: Nothing covers it.");
    expect(reportDetails({ outcome: "done", summary: "Done." })).toBeUndefined();
    expect(
      reportDetails({ outcome: "fail", summary: "Failed." }, { testOutput: "1 failing" }),
    ).toBe("Output (end):\n1 failing");
  });
});

describe("run counters", () => {
  it("counts work sent back along failure routes, not triage decisions or success", () => {
    expect(isCycle(step("qa"), "changes")).toBe(true);
    expect(isCycle(step("tests"), "fail")).toBe(true);
    expect(isCycle(step("qa"), "pass")).toBe(false);
    expect(isCycle(step("review"), "revise")).toBe(false);
    let record = recordFor();
    record = move(record, "qa", "review", true, true).record;
    record = move(record, "review", "implement", true, false).record;
    record = move(record, "qa", "review", true, true).record;
    expect(record.run.counters?.cycles).toEqual({ "qa->review": 2 });
    expect(bumpCounter(bumpCounter(record.run, "redos"), "redos").counters?.redos).toBe(2);
  });

  it("adds up the usage of a run's threads", () => {
    const usage = (input: number, cost: number | null) => ({
      turns: 1,
      inputTokens: input,
      cachedInputTokens: 0,
      outputTokens: 10,
      reasoningTokens: 0,
      estimatedCostUsd: cost,
      unpricedTurns: cost === null ? 1 : 0,
    });
    expect(sumUsage([null, null])).toBeNull();
    expect(sumUsage([usage(100, 0.5), null, usage(50, null), usage(1, 0.25)])).toEqual({
      turns: 3,
      inputTokens: 151,
      cachedInputTokens: 0,
      outputTokens: 30,
      reasoningTokens: 0,
      estimatedCostUsd: 0.75,
      unpricedTurns: 1,
    });
  });
});
