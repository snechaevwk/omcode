import { validateAgentMode } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  applyReport,
  bumpCounter,
  isCycle,
  move,
  nextStep,
  type RunRecord,
  stepOf,
} from "./flow.ts";
import { BUILTIN_MODES, BUILTIN_ROLES } from "./presets.ts";
import { reportDetails, stepPrompt } from "./prompts.ts";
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

  it("ends the run on `end` routes", () => {
    const quick = BUILTIN_MODES.find((mode) => mode.id === "quick")!;
    expect(
      nextStep(
        recordFor({ run: { ...recordFor().run, mode: quick } }),
        stepOf(quick, "tests")!,
        "pass",
      ),
    ).toEqual({
      type: "end",
    });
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
