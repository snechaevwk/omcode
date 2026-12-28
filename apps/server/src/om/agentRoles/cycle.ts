// How a review cycle moves: reviewers check a set of changes, blocking findings go back to the main
// agent at most MAX_ROUNDS - 1 times, the Guard rates what is left, and the work is published.
// Pure, so the rules are tested without threads.
import {
  type AgentRole,
  type FindingResponse,
  type ReviewEntry,
  ThreadReviewState,
} from "@t3tools/contracts/omAgentRoles";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { type CheckoutState, textHash } from "./checkout.ts";

/** Reviews per cycle: the first look plus one re-check after the main agent answers. */
const MAX_ROUNDS = 2;

export const CyclePhase = Schema.Literals([
  "findings",
  "responding",
  "guard",
  "outcome",
  /** The guard held the change; the user decides whether to publish it. */
  "held",
  "done",
]);
export type CyclePhase = typeof CyclePhase.Type;

export const Cycle = Schema.Struct({
  number: Schema.Number,
  phase: CyclePhase,
  round: Schema.Number,
  /** The findings reviewers this round runs. */
  roundRoles: Schema.Array(Schema.String),
  /** The main agent's turn answering findings, kept so a restart waits for it. */
  leadTurnId: Schema.NullOr(Schema.String),
  /** The user's answer to a held change. */
  publishAs: Schema.NullOr(Schema.Literals(["ready", "draft"])),
});
export type Cycle = typeof Cycle.Type;

const PendingTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  /** 0 for the review itself, 1 for the turn asking again for its report. */
  attempt: Schema.Number,
});

const QueuedCheckout = Schema.Struct({
  path: Schema.String,
  /** The project its pull request belongs to. */
  projectId: Schema.String,
  /**
   * Its fingerprint when OM Code last published it. Unchanged since, it needs no review: a branch
   * whose pull request merged still differs from main, and must not be published again.
   */
  published: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type QueuedCheckout = typeof QueuedCheckout.Type;

/** What the server keeps of a thread besides what clients see. */
export const ThreadRecord = Schema.Struct({
  state: ThreadReviewState,
  cycle: Schema.NullOr(Cycle),
  /** The checkout fingerprint the last cycle reviewed, so an unchanged turn starts none. */
  reviewedFingerprint: Schema.NullOr(Schema.String),
  /**
   * Checkouts the main agent asked a pull request for. Reviewers check them with the thread's
   * own, and their pull requests open only after the review.
   */
  checkouts: Schema.Array(QueuedCheckout).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Bumps for every turn the server sends, so each command id is new. */
  seq: Schema.Number,
  /** Reviewer turns under way, by review entry id. */
  turns: Schema.Record(Schema.String, PendingTurn),
});
export type ThreadRecord = typeof ThreadRecord.Type;

export const isCycleActive = (cycle: Cycle | null): boolean =>
  cycle !== null && cycle.phase !== "done" && cycle.phase !== "held";

export const entryId = (cycle: number, round: number, roleId: string): string =>
  `${cycle}:${round}:${roleId}`;

/** The setup's reviewer roles that still exist, split into findings reviewers and the guard. */
export const setupReviewers = (
  record: ThreadRecord,
  roles: ReadonlyArray<AgentRole>,
): { readonly findings: ReadonlyArray<AgentRole>; readonly guard: AgentRole | undefined } => {
  const chosen = record.state.setup.reviewers.flatMap((id) => {
    const role = roles.find((candidate) => candidate.id === id);
    return role === undefined ? [] : [role];
  });
  return {
    findings: chosen.filter((role) => role.kind !== "guard"),
    guard: chosen.find((role) => role.kind === "guard"),
  };
};

/**
 * Whether the thread's pull requests wait for a cycle: when it has reviewers, or OM Code
 * publishes its work. Null when they open right away.
 */
export const pullRequestsWait = (
  record: ThreadRecord,
  roles: ReadonlyArray<AgentRole>,
): { readonly reviewers: boolean } | null => {
  const { findings, guard } = setupReviewers(record, roles);
  const reviewers = findings.length > 0 || guard !== undefined;
  return reviewers || record.state.setup.outcome === "pull_request" ? { reviewers } : null;
};

/** The record with a pull request asked for `checkout`, opened at the end of the next cycle. */
export const queueCheckout = (
  record: ThreadRecord,
  checkout: Pick<QueuedCheckout, "path" | "projectId">,
): ThreadRecord =>
  record.checkouts.some((queued) => queued.path === checkout.path)
    ? record
    : { ...record, checkouts: [...record.checkouts, { ...checkout, published: null }] };

/** The queued checkouts, each with the fingerprint OM Code just published it at. */
export const settleCheckouts = (
  checkouts: ReadonlyArray<QueuedCheckout>,
  published: ReadonlyArray<{ readonly path: string; readonly fingerprint: string }>,
): ReadonlyArray<QueuedCheckout> =>
  checkouts.map((checkout) => {
    const done = published.find((entry) => entry.path === checkout.path);
    return done === undefined ? checkout : { ...checkout, published: done.fingerprint };
  });

/** A checkout a cycle reviews. */
export interface ReviewedCheckout {
  readonly state: CheckoutState;
  readonly projectId: string;
  /** The checkout the thread runs in. */
  readonly own: boolean;
  /** The main agent asked a pull request for it. */
  readonly queued: boolean;
  /** For a queued checkout not the thread's own, its fingerprint when OM Code last published it. */
  readonly published: string | null;
}

/** The checkouts with changes, leaving out queued ones unchanged since OM Code published them. */
export const changedCheckouts = (
  checkouts: ReadonlyArray<ReviewedCheckout>,
): ReadonlyArray<ReviewedCheckout> =>
  checkouts.filter(
    (checkout) =>
      checkout.state.files.length > 0 && checkout.state.fingerprint !== checkout.published,
  );

/** One fingerprint for the changed checkouts. A lone checkout keeps its own, as before. */
export const checkoutsFingerprint = (changed: ReadonlyArray<ReviewedCheckout>): string =>
  changed.length === 1
    ? changed[0]!.state.fingerprint
    : textHash(
        changed
          .map((checkout) => `${checkout.state.path}\n${checkout.state.fingerprint}`)
          .join("\n"),
      );

/**
 * The checkouts whose pull requests a cycle opens: every changed one when OM Code publishes the
 * work, and otherwise only those the main agent asked a pull request for.
 */
export const checkoutsToPublish = (
  record: ThreadRecord,
  changed: ReadonlyArray<ReviewedCheckout>,
): ReadonlyArray<ReviewedCheckout> =>
  record.state.setup.outcome === "pull_request"
    ? changed
    : changed.filter((checkout) => checkout.queued);

const phaseAfterFindings = (guard: AgentRole | undefined): CyclePhase =>
  guard === undefined ? "outcome" : "guard";

/** A new cycle for the changes now in the checkout. */
export const startCycle = (
  record: ThreadRecord,
  roles: ReadonlyArray<AgentRole>,
  fingerprint: string,
  now: string,
): ThreadRecord => {
  const { findings, guard } = setupReviewers(record, roles);
  const number = record.state.cycle + 1;
  return {
    ...record,
    reviewedFingerprint: fingerprint,
    turns: {},
    cycle: {
      number,
      phase: findings.length > 0 ? "findings" : phaseAfterFindings(guard),
      round: 1,
      roundRoles: findings.map((role) => role.id),
      leadTurnId: null,
      publishAs: null,
    },
    state: {
      ...record.state,
      cycle: number,
      status: findings.length > 0 || guard !== undefined ? "reviewing" : "publishing",
      detail: null,
      startedAt: now,
    },
  };
};

const roundEntries = (record: ThreadRecord): ReadonlyArray<ReviewEntry> => {
  const cycle = record.cycle;
  if (cycle === null) return [];
  return record.state.reviews.filter(
    (entry) =>
      entry.cycle === cycle.number && entry.round === cycle.round && entry.roleKind !== "guard",
  );
};

/** This round's finished reviews that left blocking findings. */
const blockingEntries = (record: ThreadRecord): ReadonlyArray<ReviewEntry> =>
  roundEntries(record).filter(
    (entry) => entry.status === "done" && entry.findings.some((finding) => finding.blocking),
  );

/** Where the cycle goes once every reviewer of the round has reported. */
export const afterRound = (
  record: ThreadRecord,
  guard: AgentRole | undefined,
): { readonly phase: CyclePhase; readonly blocking: ReadonlyArray<ReviewEntry> } => {
  const blocking = blockingEntries(record);
  const round = record.cycle?.round ?? MAX_ROUNDS;
  if (blocking.length > 0 && round < MAX_ROUNDS) return { phase: "responding", blocking };
  return { phase: phaseAfterFindings(guard), blocking: [] };
};

/**
 * The record after the main agent answered this round's blocking findings: each answer goes to
 * the review it names, and the reviewers with blocking findings check again.
 */
export const applyResponses = (
  record: ThreadRecord,
  responses: ReadonlyArray<FindingResponse>,
): ThreadRecord => {
  const cycle = record.cycle;
  if (cycle === null) return record;
  const blocking = blockingEntries(record);
  const owner = (response: FindingResponse): string | undefined => {
    const title = response.finding.trim().toLowerCase();
    return (
      blocking.find((entry) =>
        entry.findings.some(
          (finding) => finding.blocking && finding.title.trim().toLowerCase() === title,
        ),
      ) ?? blocking[0]
    )?.id;
  };
  const byEntry = new Map<string, Array<FindingResponse>>();
  for (const response of responses) {
    const id = owner(response);
    if (id === undefined) continue;
    byEntry.set(id, [...(byEntry.get(id) ?? []), response]);
  }
  return {
    ...record,
    cycle: {
      ...cycle,
      phase: "findings",
      round: cycle.round + 1,
      roundRoles: blocking.map((entry) => entry.roleId),
      leadTurnId: null,
    },
    state: {
      ...record.state,
      status: "reviewing",
      reviews: record.state.reviews.map((entry) =>
        byEntry.has(entry.id) ? { ...entry, responses: byEntry.get(entry.id)! } : entry,
      ),
    },
  };
};

/** The guard verdict of the cycle, if the guard ran. */
const cycleVerdict = (record: ThreadRecord): ReviewEntry["verdict"] =>
  record.state.reviews.find(
    (entry) => entry.cycle === record.cycle?.number && entry.roleKind === "guard",
  )?.verdict ?? null;

/**
 * How the cycle's pull request opens. A held change waits for the user, unless the thread is
 * autonomous, which opens it as a draft.
 */
export const publishMode = (record: ThreadRecord): "ready" | "draft" | "wait" => {
  if (record.cycle?.publishAs) return record.cycle.publishAs;
  if (cycleVerdict(record) !== "hold") return "ready";
  return record.state.setup.autonomous ? "draft" : "wait";
};

/** The record with the cycle over. Reviews still running are marked cancelled. */
export const endCycle = (
  record: ThreadRecord,
  detail: string | null,
  now: string,
  status: "idle" | "failed" = "idle",
): ThreadRecord => ({
  ...record,
  turns: {},
  cycle: record.cycle === null ? null : { ...record.cycle, phase: "done", leadTurnId: null },
  state: {
    ...record.state,
    status,
    detail,
    startedAt: null,
    reviews: record.state.reviews.map((entry) =>
      entry.status === "running" ? { ...entry, status: "cancelled", endedAt: now } : entry,
    ),
  },
});
