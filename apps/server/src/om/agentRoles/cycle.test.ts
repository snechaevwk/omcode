import {
  type AgentRole,
  AgentRolesDocument,
  type GuardRating,
  guardVerdict,
  type ReviewEntry,
  type ReviewFinding,
  type ThreadSetup,
} from "@t3tools/contracts/omAgentRoles";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { changeAreas, type CheckoutState } from "./checkout.ts";
import {
  afterRound,
  applyResponses,
  changedCheckouts,
  checkoutsFingerprint,
  checkoutsToPublish,
  endCycle,
  entryId,
  publishMode,
  pullRequestsWait,
  queueCheckout,
  type ReviewedCheckout,
  settleCheckouts,
  setupReviewers,
  startCycle,
  type ThreadRecord,
} from "./cycle.ts";
import { BUILTIN_ROLES, decodeDocument, encodeDocument } from "./presets.ts";
import { guardPrompt, leadInstructions, pullRequestNotes, reviewPrompt } from "./prompts.ts";

const AT = "2026-12-10T12:00:00.000Z";
const critic = BUILTIN_ROLES.find((role) => role.id === "critic")!;
const guard = BUILTIN_ROLES.find((role) => role.id === "guard")!;
const security: AgentRole = {
  ...critic,
  id: "security",
  name: "Security",
  kind: "reviewer",
  instructions: "Check permissions.",
};
const roles = [...BUILTIN_ROLES, security];

const record = (setup: Partial<ThreadSetup> = {}): ThreadRecord => ({
  state: {
    threadId: "thread-1",
    projectId: "project-1",
    setup: { plan: false, reviewers: [], autonomous: false, outcome: "pull_request", ...setup },
    instructions: "",
    instructionsKey: "k",
    deliveredKey: null,
    status: "idle",
    detail: null,
    cycle: 0,
    reviews: [],
    roleThreads: {},
    pullRequest: null,
    startedAt: null,
    updatedAt: AT,
  },
  cycle: null,
  reviewedFingerprint: null,
  checkouts: [],
  seq: 0,
  turns: {},
});

const finding = (title: string, blocking: boolean): ReviewFinding => ({
  title,
  detail: "",
  evidence: "src/a.ts:1",
  location: null,
  severity: "high",
  blocking,
});

/** A finished review of the record's current round. */
const reviewed = (
  current: ThreadRecord,
  role: AgentRole,
  findings: ReadonlyArray<ReviewFinding>,
): ThreadRecord => {
  const cycle = current.cycle!;
  const entry: ReviewEntry = {
    id: entryId(cycle.number, cycle.round, role.id),
    roleId: role.id,
    roleName: role.name,
    roleKind: role.kind,
    cycle: cycle.number,
    round: cycle.round,
    threadId: null,
    status: "done",
    verdict: findings.some((candidate) => candidate.blocking) ? "gaps" : "meets",
    summary: "",
    findings,
    requirements: [],
    ratings: [],
    responses: [],
    startedAt: AT,
    endedAt: AT,
  };
  return { ...current, state: { ...current.state, reviews: [...current.state.reviews, entry] } };
};

const ratings = (risks: Partial<Record<GuardRating["area"], GuardRating["risk"]>>) =>
  Object.entries(risks).map(([area, risk]) => ({
    area: area as GuardRating["area"],
    risk: risk!,
    evidence: "",
  }));

describe("agent role review cycles", () => {
  it("starts with the findings reviewers, then the guard, then publishing", () => {
    const both = startCycle(
      record({ reviewers: ["guard", "critic", "security"] }),
      roles,
      "f1",
      AT,
    );
    expect(both.cycle).toMatchObject({ number: 1, phase: "findings", round: 1 });
    expect(both.cycle?.roundRoles).toEqual(["critic", "security"]);
    expect(both.state).toMatchObject({ status: "reviewing", cycle: 1, startedAt: AT });
    expect(both.reviewedFingerprint).toBe("f1");

    expect(startCycle(record({ reviewers: ["guard"] }), roles, "f", AT).cycle?.phase).toBe("guard");
    const none = startCycle(record(), roles, "f", AT);
    expect(none.cycle?.phase).toBe("outcome");
    expect(none.state.status).toBe("publishing");
  });

  it("ignores reviewers that were deleted", () => {
    const { findings, guard: found } = setupReviewers(
      record({ reviewers: ["critic", "gone", "guard"] }),
      roles,
    );
    expect(findings.map((role) => role.id)).toEqual(["critic"]);
    expect(found?.id).toBe("guard");
  });

  it("ships Performance as a built-in reviewer that reports findings", () => {
    expect(BUILTIN_ROLES.map((role) => role.id)).toEqual(["critic", "guard", "performance"]);
    const { findings, guard: found } = setupReviewers(
      record({ reviewers: ["critic", "performance", "guard"] }),
      roles,
    );
    expect(findings.map((role) => role.id)).toEqual(["critic", "performance"]);
    expect(found?.id).toBe("guard");
  });

  it("hands blocking findings back once, then moves on with what is left", () => {
    const started = startCycle(
      record({ reviewers: ["critic", "security", "guard"] }),
      roles,
      "f",
      AT,
    );
    const round1 = reviewed(
      reviewed(started, critic, [finding("Missing retry", true), finding("Naming", false)]),
      security,
      [finding("Style", false)],
    );
    const first = afterRound(round1, guard);
    expect(first.phase).toBe("responding");
    expect(first.blocking.map((entry) => entry.roleId)).toEqual(["critic"]);

    const answered = applyResponses(round1, [
      { finding: "missing retry ", action: "rejected", reason: "The user asked for no retries." },
    ]);
    expect(answered.cycle).toMatchObject({ phase: "findings", round: 2, roundRoles: ["critic"] });
    expect(answered.state.reviews.find((entry) => entry.roleId === "critic")?.responses).toEqual([
      { finding: "missing retry ", action: "rejected", reason: "The user asked for no retries." },
    ]);

    // The re-check still blocks, but the round limit sends the change to the guard.
    const round2 = reviewed(answered, critic, [finding("Missing retry", true)]);
    expect(afterRound(round2, guard)).toEqual({ phase: "guard", blocking: [] });
    expect(afterRound(round2, undefined).phase).toBe("outcome");
  });

  it("opens a held change only when the thread is autonomous, as a draft", () => {
    const held = (autonomous: boolean, publishAs: "ready" | "draft" | null = null) => {
      const started = startCycle(record({ reviewers: ["guard"], autonomous }), roles, "f", AT);
      const withGuard = reviewed(started, guard, []);
      return {
        ...withGuard,
        cycle: { ...withGuard.cycle!, publishAs },
        state: {
          ...withGuard.state,
          reviews: withGuard.state.reviews.map((entry) => ({ ...entry, verdict: "hold" as const })),
        },
      };
    };
    expect(publishMode(held(false))).toBe("wait");
    expect(publishMode(held(true))).toBe("draft");
    expect(publishMode(held(false, "ready"))).toBe("ready");
    expect(publishMode(startCycle(record(), roles, "f", AT))).toBe("ready");
  });

  it("cancels reviews still running when a cycle ends", () => {
    const started = startCycle(record({ reviewers: ["critic"] }), roles, "f", AT);
    const running = reviewed(started, critic, []);
    const runningEntry = { ...running.state.reviews[0]!, status: "running" as const };
    const ended = endCycle(
      { ...running, state: { ...running.state, reviews: [runningEntry] } },
      "Stopped.",
      AT,
    );
    expect(ended.cycle?.phase).toBe("done");
    expect(ended.state).toMatchObject({ status: "idle", detail: "Stopped.", startedAt: null });
    expect(ended.state.reviews[0]?.status).toBe("cancelled");
  });
});

const state = (path: string, files: ReadonlyArray<string>, fingerprint = `${path}-f`) =>
  ({
    path,
    branch: "fix-retry",
    defaultBranch: "main",
    head: "head",
    base: "base-of-" + path,
    files: files.map((file) => ({ path: file, added: 1, removed: 0, untracked: false })),
    fingerprint,
  }) satisfies CheckoutState;

const reviewedCheckout = (
  path: string,
  files: ReadonlyArray<string>,
  flags: { readonly own?: boolean; readonly queued?: boolean } = {},
): ReviewedCheckout => ({
  state: state(path, files),
  projectId: "project-1",
  own: flags.own ?? false,
  queued: flags.queued ?? false,
  published: null,
});

it.effect(
  "preserves custom reviewers and instruction overrides through a save by the previous server",
  () =>
    Effect.gen(function* () {
      const legacy = {
        version: 1,
        roles: [
          { ...critic, instructions: "Check retries." },
          { ...guard, instructions: "" },
          security,
        ],
      };
      const migrated = yield* decodeDocument(JSON.stringify(legacy));
      expect(migrated.roles).toEqual([
        { ...critic, instructions: `${critic.instructions}\n\nCheck retries.` },
        guard,
        security,
      ]);
      const previousFormat = Schema.fromJsonString(AgentRolesDocument);
      const readPrevious = Schema.decodeUnknownEffect(previousFormat);
      const writePrevious = Schema.encodeEffect(previousFormat);
      expect(yield* readPrevious(yield* encodeDocument(migrated))).toEqual(legacy);
      const edited = {
        ...migrated,
        roles: [
          { ...critic, instructions: "Check only retries." },
          { ...guard, instructions: "Prioritize rollback." },
          security,
        ],
      };
      const rolledBack = yield* readPrevious(yield* encodeDocument(edited));
      expect(rolledBack.roles[2]).toEqual(security);
      const renamed = { ...security, name: "Permissions" };
      const saved = yield* decodeDocument(
        yield* writePrevious({
          ...rolledBack,
          roles: rolledBack.roles.map((role) => (role.id === security.id ? renamed : role)),
        }),
      );
      expect(saved.roles).toEqual([edited.roles[0], edited.roles[1], renamed]);
      const context = {
        checkouts: [state("/w/app", [])],
        request: [],
        claims: "",
        decisionLog: null,
      };
      const review = reviewPrompt(saved.roles[0]!, context);
      expect(review).toContain("Check only retries.");
      expect(review).not.toContain("Turn the request into a checklist");
      const assessment = guardPrompt(saved.roles[1]!, { ...context, reviews: [] });
      expect(assessment).toContain("Prioritize rollback.");
      expect(assessment).not.toContain("- production_impact. High:");
      const performance = BUILTIN_ROLES.find((role) => role.id === "performance")!;
      const repurposed = { ...renamed, id: performance.id };
      const copy = { ...performance, id: "performance-copy" };
      expect(reviewPrompt(repurposed, context)).toBe(reviewPrompt(renamed, context));
      expect(reviewPrompt(copy, context)).toBe(reviewPrompt(performance, context));
    }),
);

describe("checkouts a cycle covers", () => {
  it("holds pull requests whenever a cycle runs: with reviewers, or when OM Code publishes", () => {
    expect(pullRequestsWait(record({ reviewers: ["critic"] }), roles)).toEqual({ reviewers: true });
    expect(pullRequestsWait(record({ reviewers: ["guard"], outcome: "summary" }), roles)).toEqual({
      reviewers: true,
    });
    expect(pullRequestsWait(record(), roles)).toEqual({ reviewers: false });
    expect(pullRequestsWait(record({ outcome: "summary" }), roles)).toBeNull();
    // A reviewer that was deleted reviews nothing.
    expect(pullRequestsWait(record({ reviewers: ["gone"], outcome: "summary" }), roles)).toBeNull();
  });

  it("queues each checkout once", () => {
    const service = { path: "/w/service", projectId: "project-2" };
    const once = queueCheckout(record(), service);
    expect(queueCheckout(once, service).checkouts).toEqual([{ ...service, published: null }]);
    expect(queueCheckout(once, { path: "/w/app", projectId: "project-1" }).checkouts).toHaveLength(
      2,
    );
  });

  it("leaves a published checkout out until it changes again", () => {
    const queued = settleCheckouts(
      [
        { path: "/w/service", projectId: "project-2", published: null },
        { path: "/w/app", projectId: "project-3", published: null },
      ],
      [{ path: "/w/service", fingerprint: "/w/service-f" }],
    );
    expect(queued.map((checkout) => checkout.published)).toEqual(["/w/service-f", null]);
    const service = reviewedCheckout("/w/service", ["a.ts"], { queued: true });
    expect(changedCheckouts([{ ...service, published: "/w/service-f" }])).toEqual([]);
    expect(changedCheckouts([{ ...service, published: "/w/service-old" }])).toHaveLength(1);
  });

  it("starts a cycle on a change in any checkout, keeping a lone checkout's fingerprint", () => {
    const own = reviewedCheckout("/w/hub", [], { own: true });
    const service = reviewedCheckout("/w/service", ["src/retry.ts"], { queued: true });
    const app = reviewedCheckout("/w/app", ["src/app.ts"]);
    expect(changedCheckouts([own, service, app])).toEqual([service, app]);
    expect(checkoutsFingerprint([service])).toBe("/w/service-f");
    const both = checkoutsFingerprint([service, app]);
    expect(both).not.toBe(checkoutsFingerprint([service]));
    const appMoved = { ...app, state: { ...app.state, fingerprint: "/w/app-g" } };
    expect(checkoutsFingerprint([service, appMoved])).not.toBe(both);
  });

  it("publishes every changed checkout, or with a summary only those asked for", () => {
    const own = reviewedCheckout("/w/app", ["a.ts"], { own: true });
    const service = reviewedCheckout("/w/service", ["b.ts"], { queued: true });
    const sibling = reviewedCheckout("/w/sibling", ["c.ts"]);
    const changed = [own, service, sibling];
    expect(checkoutsToPublish(record(), changed)).toEqual(changed);
    expect(checkoutsToPublish(record({ outcome: "summary" }), changed)).toEqual([service]);
  });

  it("shows reviewers and the guard every changed checkout", () => {
    const context = {
      checkouts: [state("/w/hub", ["docs/a.md"]), state("/w/service", ["src/auth/token.ts"])],
      request: ["Fix the retry"],
      claims: "Done.",
      decisionLog: null,
    };
    const review = reviewPrompt(critic, context);
    expect(review).toContain("They span 2 checkouts; review each.");
    expect(review).toContain("In `/w/hub` on branch `fix-retry`: `git diff base-of-/w/hub`");
    expect(review).toContain("In `/w/service` on branch `fix-retry`");
    expect(review).toContain("- src/auth/token.ts (+1 −0)");
    const assessment = guardPrompt(guard, { ...context, reviews: [] });
    expect(assessment).toContain("the changes in `/w/hub` and `/w/service`");
    expect(assessment).toContain("- `service`: Branch `fix-retry`");
    expect(assessment).toContain("- Auth, permissions and secrets: service/src/auth/token.ts");

    const single = reviewPrompt(critic, { ...context, checkouts: [context.checkouts[1]!] });
    expect(single).not.toContain("checkouts; review each");
    expect(
      guardPrompt(guard, { ...context, checkouts: [context.checkouts[1]!], reviews: [] }),
    ).toContain("- Auth, permissions and secrets: src/auth/token.ts");
  });
});

describe("guard verdict", () => {
  it("holds on any high or unknown risk, or an area left unrated", () => {
    const allLow = ratings({
      production_impact: "low",
      security: "low",
      verification: "low",
      docs_clarity: "low",
      alignment: "low",
    });
    expect(guardVerdict(allLow)).toBe("ship");
    expect(
      guardVerdict(allLow.map((r) => (r.area === "docs_clarity" ? { ...r, risk: "medium" } : r))),
    ).toBe("ship_with_notes");
    expect(
      guardVerdict(allLow.map((r) => (r.area === "security" ? { ...r, risk: "high" } : r))),
    ).toBe("hold");
    expect(
      guardVerdict(allLow.map((r) => (r.area === "verification" ? { ...r, risk: "unknown" } : r))),
    ).toBe("hold");
    expect(guardVerdict(allLow.filter((r) => r.area !== "alignment"))).toBe("hold");
  });
});

describe("agent role prompts", () => {
  it("tells the main agent how the setup runs", () => {
    const text = leadInstructions({
      setup: { plan: true, reviewers: [], autonomous: true, outcome: "pull_request" },
      reviewers: [],
    });
    expect(text).toContain("hand them to subagents");
    expect(text).toContain("docs/decisions/<branch>.md");
    expect(text).toContain("Do not commit, push or open a pull request");
    expect(text).toContain(
      "If you change other repositories, do not commit or push there either: ask for each one's pull request with pull_request_create, passing the checkout's absolute path as `checkout`, and OM Code opens it with this one.",
    );
    expect(
      leadInstructions({
        setup: { plan: false, reviewers: ["critic"], autonomous: false, outcome: "pull_request" },
        reviewers: [critic],
      }),
    ).toContain("OM Code opens it with this one, after the review.");
    expect(text).toContain("wakes you on new comments");
    expect(text).toContain("no attribution or Co-Authored-By lines");
    const summary = leadInstructions({
      setup: { plan: false, reviewers: [], autonomous: false, outcome: "summary" },
      reviewers: [],
    });
    expect(summary).not.toContain("wakes you on new comments");
  });

  it("publishes complete reviewer summaries and refers overlong Guard evidence to the review", () => {
    const supportingDetail =
      " Tested installs with the old and new config, tested an interrupted retry after the first write, checked that an unsuccessful patch preserved the draft, and confirmed the button re-enabled only after a new hold was shown.";
    const entry: ReviewEntry = {
      id: "1:1:guard",
      roleId: "guard",
      roleName: "Guard",
      roleKind: "guard",
      cycle: 1,
      round: 1,
      threadId: null,
      status: "done",
      verdict: "ship_with_notes",
      summary: "",
      findings: [],
      requirements: [],
      ratings: [
        { area: "production_impact", risk: "medium", evidence: "oversized ".repeat(7_000) },
        { area: "security", risk: "medium", evidence: "Checked `a | b`.\nNo access change." },
        {
          area: "verification",
          risk: "medium",
          evidence: `Targeted checks passed, e.g. Vitest and the type checker.${supportingDetail}`,
        },
        {
          area: "docs_clarity",
          risk: "high",
          evidence: `1. Vitest and the type checker passed. 2.${supportingDetail}`,
        },
        {
          area: "alignment",
          risk: "low",
          evidence: `The check printed \`Passed. Next check pending\` before exiting.${supportingDetail}`,
        },
      ],
      responses: [],
      startedAt: AT,
      endedAt: AT,
    };
    const summary = `The focused checks passed.${supportingDetail}`;
    const notes = pullRequestNotes({
      reviews: [
        ...BUILTIN_ROLES.filter((role) => role.kind !== "guard").map((role): ReviewEntry => ({
          ...entry,
          roleId: role.id,
          roleName: role.name,
          roleKind: role.kind,
          verdict: "meets",
          summary,
          ratings: [],
        })),
        entry,
      ],
      decisionLog: "docs/decisions/x.md",
    });
    expect(notes).toContain(`**Critic:** meets the request. ${summary}`);
    expect(notes).toContain(`**Performance:** Pass. ${summary}`);
    expect(notes).toContain("| Security | medium | Checked `a \\| b`. No access change. |");
    expect(notes).toContain("| Production impact | medium | See the Guard review for evidence. |");
    expect(notes).toContain("| Verification | medium | See the Guard review for evidence. |");
    expect(notes).toContain("| Docs and clarity | high | See the Guard review for evidence. |");
    expect(notes).toContain("| Alignment | Pass | See the Guard review for evidence. |");
    expect(notes).toContain("**Decision log:** `docs/decisions/x.md`");
  });

  it("sorts changed files into the areas the guard checks", () => {
    const areas = changeAreas(
      [
        "packages/contracts/src/rpc.ts",
        "db/migrations/001.sql",
        "pnpm-lock.yaml",
        "docs/a.md",
        "src/auth/x.test.ts",
      ].map((path) => ({ path, added: 1, removed: 0, untracked: false })),
    );
    expect(areas.interfaces).toEqual(["packages/contracts/src/rpc.ts"]);
    expect(areas.migrations).toEqual(["db/migrations/001.sql"]);
    expect(areas.dependencies).toEqual(["pnpm-lock.yaml"]);
    expect(areas.docs).toEqual(["docs/a.md"]);
    expect(areas.tests).toEqual(["src/auth/x.test.ts"]);
    expect(areas.security).toEqual(["src/auth/x.test.ts"]);
  });
});
