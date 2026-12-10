// OM Code fork: agent roles. A thread's main agent does the work. Reviewers (the Critic, the
// Guard and any the user adds) check it in threads of their own, and the work ends with a pull
// request or a summary.
import * as Schema from "effect/Schema";

import { ModelSelection } from "./modelSelection.ts";
import { ThreadUsageSummary } from "./omThreadUsage.ts";

const Slug = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/));

/**
 * `critic` checks the work against what the user asked, `guard` rates whether it can ship,
 * `reviewer` is a critic with the user's own focus, and `implementer` is the model the main
 * agent hands independent parts of a plan to.
 */
export const AgentRoleKind = Schema.Literals(["critic", "guard", "reviewer", "implementer"]);
export type AgentRoleKind = typeof AgentRoleKind.Type;

export const AgentRole = Schema.Struct({
  id: Slug,
  name: Schema.String,
  description: Schema.String,
  /** CSS colour for the role's chips. */
  color: Schema.String,
  kind: AgentRoleKind,
  /** Markdown added to every prompt this role gets. */
  instructions: Schema.String,
  /** Null follows the thread's model. */
  model: Schema.NullOr(ModelSelection),
});
export type AgentRole = typeof AgentRole.Type;

export const AgentRolesDocument = Schema.Struct({
  version: Schema.Literal(1),
  roles: Schema.Array(AgentRole),
});
export type AgentRolesDocument = typeof AgentRolesDocument.Type;

/** Roles that review a thread's work, in the order their results are shown. */
export const reviewerRoles = (roles: ReadonlyArray<AgentRole>): ReadonlyArray<AgentRole> =>
  roles.filter((role) => role.kind !== "implementer");

/** How a thread runs around its main agent. */
export const ThreadSetup = Schema.Struct({
  /** The main agent plans first, with a "done when" list, and may hand parts to implementers. */
  plan: Schema.Boolean,
  /** Ids of the reviewer roles that check the work after a turn that changed files. */
  reviewers: Schema.Array(Slug),
  /** Nobody waits for the user: agents decide, and log their decisions in the checkout. */
  autonomous: Schema.Boolean,
  outcome: Schema.Literals(["pull_request", "summary"]),
});
export type ThreadSetup = typeof ThreadSetup.Type;

/** A plain thread: the main agent alone, ending with its own reply. */
export const DEFAULT_THREAD_SETUP: ThreadSetup = {
  plan: false,
  reviewers: [],
  autonomous: false,
  outcome: "summary",
};

/** Whether a setup changes anything about a plain thread. */
export const threadSetupIsActive = (setup: ThreadSetup): boolean =>
  setup.plan || setup.reviewers.length > 0 || setup.autonomous || setup.outcome === "pull_request";

export const ReviewSeverity = Schema.Literals(["low", "medium", "high", "critical"]);
export type ReviewSeverity = typeof ReviewSeverity.Type;

export const ReviewFinding = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** file:line, or a command and what it printed. */
  evidence: Schema.String,
  location: Schema.NullOr(Schema.String),
  severity: ReviewSeverity,
  /** Only findings with evidence that the request is unmet or something broke go back. */
  blocking: Schema.Boolean,
});
export type ReviewFinding = typeof ReviewFinding.Type;

export const RequirementCheck = Schema.Struct({
  requirement: Schema.String,
  status: Schema.Literals(["met", "partial", "missing"]),
  evidence: Schema.String,
});
export type RequirementCheck = typeof RequirementCheck.Type;

export const GUARD_AREAS = [
  "production_impact",
  "security",
  "verification",
  "docs_clarity",
  "alignment",
] as const;
export const GuardArea = Schema.Literals(GUARD_AREAS);
export type GuardArea = typeof GuardArea.Type;

export const GuardRisk = Schema.Literals(["low", "medium", "high", "unknown"]);
export type GuardRisk = typeof GuardRisk.Type;

export const GuardRating = Schema.Struct({
  area: GuardArea,
  risk: GuardRisk,
  evidence: Schema.String,
});
export type GuardRating = typeof GuardRating.Type;

export const GuardVerdict = Schema.Literals(["ship", "ship_with_notes", "hold"]);
export type GuardVerdict = typeof GuardVerdict.Type;

/** Any high or unknown risk holds the change; any medium ships it with notes. */
export const guardVerdict = (ratings: ReadonlyArray<GuardRating>): GuardVerdict => {
  const risks = new Set(GUARD_AREAS.map((area) => ratings.find((r) => r.area === area)?.risk));
  if (risks.has("high") || risks.has("unknown") || risks.has(undefined)) return "hold";
  return risks.has("medium") ? "ship_with_notes" : "ship";
};

/** What the main agent did with a blocking finding. */
export const FindingResponse = Schema.Struct({
  finding: Schema.String,
  action: Schema.Literals(["fixed", "rejected"]),
  reason: Schema.String,
});
export type FindingResponse = typeof FindingResponse.Type;

export const ReviewEntry = Schema.Struct({
  id: Schema.String,
  roleId: Schema.String,
  roleName: Schema.String,
  roleKind: AgentRoleKind,
  /** Each set of changes the reviewers look at is one cycle; a re-check is the next round. */
  cycle: Schema.Number,
  round: Schema.Number,
  threadId: Schema.NullOr(Schema.String),
  status: Schema.Literals(["running", "done", "failed", "cancelled"]),
  /** `meets`/`gaps` for critics and reviewers, a guard verdict for the guard. */
  verdict: Schema.NullOr(Schema.Literals(["meets", "gaps", ...GuardVerdict.literals])),
  summary: Schema.String,
  findings: Schema.Array(ReviewFinding),
  requirements: Schema.Array(RequirementCheck),
  ratings: Schema.Array(GuardRating),
  /** The main agent's answers to this review's blocking findings. */
  responses: Schema.Array(FindingResponse),
  startedAt: Schema.String,
  endedAt: Schema.NullOr(Schema.String),
});
export type ReviewEntry = typeof ReviewEntry.Type;

export const ThreadReviewStatus = Schema.Literals([
  "idle",
  /** Reviewers are checking the work. */
  "reviewing",
  /** The main agent is answering blocking findings. */
  "fixing",
  "publishing",
  /** The guard held the change and the user decides whether to publish it anyway. */
  "waiting",
  "failed",
]);
export type ThreadReviewStatus = typeof ThreadReviewStatus.Type;

export const ThreadReviewState = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.String,
  setup: ThreadSetup,
  /** What the main agent is told about the setup, carried by a chip on a user message. */
  instructions: Schema.String,
  /** Changes whenever `instructions` does; the chip's id. */
  instructionsKey: Schema.String,
  /** The key of the last instructions a user message in the thread carried. */
  deliveredKey: Schema.NullOr(Schema.String),
  status: ThreadReviewStatus,
  /** What happens now, or why it failed. */
  detail: Schema.NullOr(Schema.String),
  cycle: Schema.Number,
  reviews: Schema.Array(ReviewEntry),
  /** Role id → the thread the role reviews in. */
  roleThreads: Schema.Record(Schema.String, Schema.String),
  pullRequest: Schema.NullOr(Schema.Struct({ url: Schema.String, draft: Schema.Boolean })),
  /** When the current cycle started; null while idle. */
  startedAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type ThreadReviewState = typeof ThreadReviewState.Type;

export const isThreadReviewBusy = (status: ThreadReviewStatus): boolean =>
  status === "reviewing" || status === "fixing" || status === "publishing";

export class AgentRolesError extends Schema.TaggedError<AgentRolesError>()("AgentRolesError", {
  message: Schema.String,
}) {}

export const AgentRolesSubscribeInput = Schema.Struct({});
export const AgentRolesSaveRoleInput = Schema.Struct({ role: AgentRole });
export const AgentRolesDeleteRoleInput = Schema.Struct({ id: Schema.String });
export const AgentRolesResetInput = Schema.Struct({});
export const AgentRolesMutationResult = Schema.Struct({});

export const AgentRolesSetThreadSetupInput = Schema.Struct({
  threadId: Schema.String,
  projectId: Schema.String,
  setup: ThreadSetup,
});
export type AgentRolesSetThreadSetupInput = typeof AgentRolesSetThreadSetupInput.Type;
/** The instructions a new thread's first message carries in its setup chip. */
export const AgentRolesSetThreadSetupResult = Schema.Struct({
  instructions: Schema.String,
  instructionsKey: Schema.String,
});
export type AgentRolesSetThreadSetupResult = typeof AgentRolesSetThreadSetupResult.Type;

export const AgentRolesThreadInput = Schema.Struct({ threadId: Schema.String });
export const AgentRolesThreadUpdate = Schema.Struct({ state: Schema.NullOr(ThreadReviewState) });

/** A thread whose reviewers or publishing are still going, for the sidebar. */
export const AgentRolesActiveThread = Schema.Struct({
  threadId: Schema.String,
  status: ThreadReviewStatus,
  startedAt: Schema.String,
});
export type AgentRolesActiveThread = typeof AgentRolesActiveThread.Type;
export const AgentRolesActiveThreads = Schema.Struct({
  threads: Schema.Array(AgentRolesActiveThread),
});

export const AgentRolesControlInput = Schema.Struct({
  threadId: Schema.String,
  /**
   * `review`: check the current changes now. `stop`: stop the reviewers. `publish` and
   * `publish_draft`: open the pull request the guard held back.
   */
  action: Schema.Literals(["review", "stop", "publish", "publish_draft"]),
});
export type AgentRolesControlInput = typeof AgentRolesControlInput.Type;

/** Tokens and estimated cost of the thread and its reviewer threads. */
export const AgentRolesUsage = Schema.Struct({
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
export type AgentRolesUsage = typeof AgentRolesUsage.Type;

/** Workflow origin name reviewer threads carry, so they stay out of thread lists. */
export const OM_AGENT_ROLE_ORIGIN = "om-agent-role";

/** The thread a role reviews a thread's work in. */
export const agentRoleThreadId = (threadId: string, roleId: string): string =>
  `${OM_AGENT_ROLE_ORIGIN}:${threadId}:${roleId}`;

/** The main thread of a reviewer thread, or the thread itself. */
export const agentRoleMainThreadId = (threadId: string): string => {
  const prefix = `${OM_AGENT_ROLE_ORIGIN}:`;
  const end = threadId.lastIndexOf(":");
  return threadId.startsWith(prefix) && end > prefix.length
    ? threadId.slice(prefix.length, end)
    : threadId;
};

/** Composer context kind of the chip that carries a thread's setup to its main agent. */
export const OM_THREAD_SETUP_CONTEXT_KIND = "om-thread-setup";
