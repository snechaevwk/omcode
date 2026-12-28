// What the main agent and the reviewers are told, and the reports reviewers submit. Reviewers get
// the user's words and the changes, never the main agent's reasoning, so they judge the result
// and not the intent; the main agent then decides on their findings knowing what the user wants.
import {
  type AgentRole,
  type FindingResponse,
  GUARD_AREAS,
  type GuardArea,
  type GuardRating,
  type ReviewEntry,
  type ReviewFinding,
  type ThreadSetup,
} from "@t3tools/contracts/omAgentRoles";
import * as Schema from "effect/Schema";

import { changeAreas, type CheckoutState } from "./checkout.ts";
import { FINDINGS_GUIDANCE } from "./presets.ts";

type JsonSchema = Readonly<Record<string, Schema.Json>>;

const AREA_LABELS: Record<GuardArea, string> = {
  production_impact: "Production impact",
  security: "Security",
  verification: "Verification",
  docs_clarity: "Docs and clarity",
  alignment: "Alignment",
};

const VERDICT_LABELS: Record<NonNullable<ReviewEntry["verdict"]>, string> = {
  meets: "meets the request",
  gaps: "found gaps",
  ship: "Ship",
  ship_with_notes: "Ship with notes",
  hold: "Hold",
};

const verdictLabel = (entry: ReviewEntry) => {
  if (entry.verdict === null) return "no verdict";
  if (entry.roleKind === "reviewer" && entry.verdict === "meets") return "Pass";
  return VERDICT_LABELS[entry.verdict];
};

const ratingLabel = (risk: GuardRating["risk"]) => (risk === "low" ? "Pass" : risk);

const truncate = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max)}…` : text;

/** What the main agent is told about the thread's setup; a chip on a user message carries it. */
export const leadInstructions = (input: {
  readonly setup: ThreadSetup;
  readonly reviewers: ReadonlyArray<AgentRole>;
}): string => {
  const { setup, reviewers } = input;
  const parts = [
    "How this thread runs, as the user set it up in OM Code. It holds for the whole thread.",
  ];
  if (setup.autonomous) {
    parts.push(
      [
        "## Autonomous",
        'The user is not watching this thread. Do not ask questions or wait for approval. When you reach a decision, look at the options, choose the one the code and the request support best, apply it, and log it. A question you ask anyway is answered with "decide yourself".',
        'Keep a decision log in this checkout at `docs/decisions/<branch>.md`, where <branch> is the current branch name with `/` replaced by `-`. It is committed with the work. Sections: Plan (with a "Done when" list), Progress, Decisions (for each: the question, the options, what you chose, why, and how to undo it), Surprises, Open items. Keep it current as you work.',
        "Stop and say what you need instead of deciding when the next step is hard to undo or reaches past this task: deleting data, force-pushing, deploying, secrets or paid resources, other people's repositories. Note it under Open items. When you are blocked, stop and say why; do not retry the same thing.",
      ].join("\n\n"),
    );
  }
  if (setup.plan) {
    parts.push(
      [
        "## Plan first",
        `Before you change code, write a plan with a "Done when" list: the commands or tests that will show the request is met. ${setup.autonomous ? "Put it at the top of the decision log, then carry it out." : "Then end your turn and wait: the user approves the plan, or changes it, before you change any code."}`,
        'When parts of the plan touch separate files and do not depend on each other, hand them to subagents so they run at the same time. Give each one its files and its "Done when" checks, and have them work in this checkout, not a separate worktree. Then check and integrate their work yourself. Do small or tightly linked work yourself; a handoff costs the context you already have.',
      ].join("\n\n"),
    );
  }
  if (reviewers.length > 0) {
    parts.push(
      [
        "## Reviewers",
        `After a turn of yours that changes files, ${reviewers.map((role) => role.name).join(" and ")} review the changes in threads of their own. They see the user's request and the changes, not your reasoning. Findings that need you arrive as messages: fix each one, or reject it with your reason.`,
      ].join("\n\n"),
    );
  }
  parts.push(
    [
      "## Finishing",
      setup.outcome === "pull_request"
        ? [
            `Do not commit, push or open a pull request in this checkout: once the work is done${reviewers.length > 0 ? " and reviewed" : ""}, OM Code commits it, pushes the branch and opens the pull request, moving to a new feature branch first when the checkout is on the default branch. So a commit or branch you did not make here is OM Code publishing your work: expected, and yours to build on. If you change other repositories, do not commit or push there either: ask for each one's pull request with pull_request_create, passing the checkout's absolute path as \`checkout\`, and OM Code opens it with this one${reviewers.length > 0 ? ", after the review" : ""}.`,
            `OM Code then watches the pull request and wakes you on new comments, reviews and failed checks. Judge each comment on its merits: fix what is right, and reply to the rest with your reason, using pull_request_respond. Do not commit or push the fixes; OM Code does that${reviewers.length > 0 ? " after the reviewers" : ""}. Leave the watch on: it ends when the pull request merges or closes.`,
            "Commits, pull requests and comments go out under the user's name, so write them as the user. Never name an AI agent, harness or model, and add no attribution or Co-Authored-By lines.",
          ].join("\n\n")
        : "Do not commit or push; the user reviews the changes.",
      `End your work with a summary for the user: what changed and why, the files changed, how you checked it, what is left open, and links (pull requests, branches, related threads${setup.autonomous ? ", the decision log" : ""}).`,
    ].join("\n\n"),
  );
  return parts.join("\n\n");
};

/** What reviewers need to know about the work. */
export interface ReviewContext {
  /** The changed checkouts, the thread's own first; just its own when none changed. */
  readonly checkouts: ReadonlyArray<CheckoutState>;
  /** The user's own messages in the main thread, oldest first. */
  readonly request: ReadonlyArray<string>;
  /** The main agent's last reply. */
  readonly claims: string;
  readonly decisionLog: string | null;
}

const MAX_LISTED_FILES = 60;

const fileList = (checkout: CheckoutState): string => {
  if (checkout.files.length === 0) return "No changed files.";
  const listed = checkout.files.slice(0, MAX_LISTED_FILES).map((file) => {
    if (file.untracked) return `- ${file.path} (new, untracked)`;
    if (file.added === null) return `- ${file.path} (binary)`;
    return `- ${file.path} (+${file.added} −${file.removed ?? 0})`;
  });
  const more = checkout.files.length - listed.length;
  return [...listed, ...(more > 0 ? [`- …and ${more} more`] : [])].join("\n");
};

const requestSection = (request: ReadonlyArray<string>): string =>
  `## The user's request\n${
    request.length === 0
      ? "(No message from the user was found.)"
      : request.map((text) => truncate(text.trim(), 6000)).join("\n\n---\n\n")
  }`;

const claimsSection = (claims: string) =>
  `## The main agent's last message\nThese are claims to check, not facts.\n\n${truncate(claims.trim() || "(None.)", 6000)}`;

const whereChanged = (checkout: CheckoutState): string =>
  `In \`${checkout.path}\`${checkout.branch ? ` on branch \`${checkout.branch}\`` : ""}: \`git diff ${checkout.base}\` shows them, plus the untracked files.`;

const changesSection = (context: ReviewContext): string => {
  const { checkouts } = context;
  const lines =
    checkouts.length === 1
      ? [`## The changes\n${whereChanged(checkouts[0]!)}`, fileList(checkouts[0]!)]
      : [
          `## The changes\nThey span ${checkouts.length} checkouts; review each.`,
          ...checkouts.flatMap((checkout) => [whereChanged(checkout), fileList(checkout)]),
        ];
  if (context.decisionLog !== null) {
    lines.push(
      `The main agent logs its decisions in \`${context.decisionLog}\`: read it to see what was decided and why.`,
    );
  }
  lines.push(
    "Read anything you need and run checks, but do not change files, commit, push or switch branches.",
  );
  return lines.join("\n\n");
};

const REPLY_RULE =
  "Write your review in your reply for the person reading this thread, then submit the report.";

/** The first review of a cycle, by the Critic or a reviewer of the user's own. */
export const reviewPrompt = (role: AgentRole, context: ReviewContext): string => {
  const instructions = role.instructions.trim();
  const job =
    role.kind === "critic"
      ? instructions
      : [
          role.description.trim() ? `Role description: ${role.description.trim()}` : "",
          instructions,
          "Follow the instructions if they differ from the role description. Limit your summary, findings and verdict to this role's focus. Report missing requirements only within that scope.",
          FINDINGS_GUIDANCE,
        ]
          .filter(Boolean)
          .join("\n\n");
  return [
    `You are the **${role.name}** for a thread in OM Code. Another agent, the main agent, worked on the user's request below. You do not see its reasoning, on purpose: judge what it produced within the scope of your job.`,
    requestSection(context.request),
    claimsSection(context.claims),
    changesSection(context),
    ...(job ? ["## Your job", job] : []),
    REPLY_RULE,
  ].join("\n\n");
};

const responseLine = (response: FindingResponse): string =>
  `- ${response.finding}: ${response.action === "fixed" ? "fixed" : "rejected"}${response.reason.trim() ? ` (${response.reason.trim()})` : ""}`;

/** A later round: the reviewer checks how the main agent answered its blocking findings. */
export const recheckPrompt = (
  context: ReviewContext,
  responses: ReadonlyArray<FindingResponse>,
): string =>
  [
    "## Check again",
    `The main agent answered your blocking findings:\n${responses.length === 0 ? "(It submitted no answers.)" : responses.map(responseLine).join("\n")}`,
    `Its last message:\n\n${truncate(context.claims.trim() || "(None.)", 4000)}`,
    changesSection(context),
    "Stay within your original review scope. Check each fix, and judge each rejection on its merits: accept a reason that holds, keep a finding that is still right. Report only findings that still block or that the fixes caused, and report `meets` when none do.",
    REPLY_RULE,
  ].join("\n\n");

const findingLines = (findings: ReadonlyArray<ReviewFinding>): string =>
  findings
    .map((finding, index) =>
      [
        `${index + 1}. **${finding.title}** (${finding.severity}${finding.location ? `, ${finding.location}` : ""})`,
        `   ${finding.detail.trim()}`,
        `   Evidence: ${finding.evidence.trim()}`,
      ].join("\n"),
    )
    .join("\n");

/** The message that hands a round's blocking findings to the main agent. */
export const findingsMessage = (input: {
  readonly entries: ReadonlyArray<{ readonly entry: ReviewEntry; readonly link: string | null }>;
  readonly autonomous: boolean;
}): string => {
  const sections = input.entries.map(({ entry, link }) => {
    const blocking = entry.findings.filter((finding) => finding.blocking);
    return [
      `### ${entry.roleName}: ${blocking.length} blocking${link === null ? "" : ` (${link})`}`,
      findingLines(blocking),
    ].join("\n\n");
  });
  return [
    "## Review findings",
    "Reviewers checked your changes in threads of their own. For each finding below, fix it or reject it with your reason. You know what the user asked: reject a finding that goes against the request or is wrong, and say why.",
    ...sections,
    `Then submit your answers, one per finding. The reviewers check again afterwards.${input.autonomous ? " Log each rejected finding in the decision log." : ""}`,
  ].join("\n\n");
};

export interface GuardContext extends ReviewContext {
  readonly reviews: ReadonlyArray<ReviewEntry>;
}

const areaLine = (label: string, files: ReadonlyArray<string>): string =>
  `- ${label}: ${files.length === 0 ? "none" : `${files.slice(0, 12).join(", ")}${files.length > 12 ? `, and ${files.length - 12} more` : ""}`}`;

/** The reviews of the cycle as text, for the Guard and the summary. */
const reviewLines = (reviews: ReadonlyArray<ReviewEntry>): string => {
  const latest = new Map<string, ReviewEntry>();
  for (const entry of reviews) latest.set(entry.roleId, entry);
  return [...latest.values()]
    .map((entry) => {
      const lines = [
        `- ${entry.roleName}: ${entry.verdict === null ? entry.status : verdictLabel(entry)}. ${truncate(entry.summary.trim(), 500)}`,
      ];
      const open = entry.findings.filter((finding) => finding.blocking);
      if (open.length > 0)
        lines.push(`  Still open: ${open.map((finding) => finding.title).join("; ")}`);
      const rejected = reviews
        .filter((candidate) => candidate.roleId === entry.roleId)
        .flatMap((candidate) => candidate.responses)
        .filter((response) => response.action === "rejected");
      if (rejected.length > 0)
        lines.push(
          `  Rejected by the main agent: ${rejected.map((response) => `${response.finding} (${response.reason})`).join("; ")}`,
        );
      if (entry.ratings.length > 0)
        lines.push(
          `  ${entry.ratings.map((rating) => `${AREA_LABELS[rating.area]}: ${ratingLabel(rating.risk)}`).join(", ")}`,
        );
      return lines.join("\n");
    })
    .join("\n");
};

const checkoutName = (checkout: CheckoutState): string =>
  checkout.path.split(/[\\/]/).findLast((segment) => segment !== "") ?? checkout.path;

const checkoutFacts = (checkout: CheckoutState, named: boolean): string => {
  const added = checkout.files.reduce((sum, file) => sum + (file.added ?? 0), 0);
  const removed = checkout.files.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const untracked = checkout.files.filter((file) => file.untracked).length;
  return `- ${named ? `\`${checkoutName(checkout)}\`: ` : ""}${checkout.branch ? `Branch \`${checkout.branch}\`, ` : ""}base \`${checkout.base.slice(0, 12)}\`: ${checkout.files.length} files changed (+${added} −${removed})${untracked > 0 ? `, ${untracked} of them new and untracked` : ""}.`;
};

export const guardPrompt = (role: AgentRole, context: GuardContext): string => {
  const { checkouts } = context;
  const several = checkouts.length > 1;
  // With several checkouts, each file is named with its checkout's folder.
  const areas = changeAreas(
    checkouts.flatMap((checkout) =>
      several
        ? checkout.files.map((file) => ({
            ...file,
            path: `${checkoutName(checkout)}/${file.path}`,
          }))
        : checkout.files,
    ),
  );
  const prior = context.reviews.filter((entry) => entry.roleKind !== "guard");
  const instructions = role.instructions.trim();
  return [
    `You are the **${role.name}** for a thread in OM Code: you decide whether the ${several ? "changes" : "change"} in ${checkouts.map((checkout) => `\`${checkout.path}\``).join(" and ")} can go to production. You do not change files or ask for fixes. You rate the risk, with evidence.`,
    requestSection(context.request),
    claimsSection(context.claims),
    [
      "## Facts",
      ...checkouts.map((checkout) => checkoutFacts(checkout, several)),
      areaLine("Contracts and public interfaces", areas.interfaces),
      areaLine("Migrations", areas.migrations),
      areaLine("Auth, permissions and secrets", areas.security),
      areaLine("Dependencies", areas.dependencies),
      areaLine("Docs", areas.docs),
      areaLine("Tests", areas.tests),
      "These come from file paths only; check what the changes actually do.",
    ].join("\n"),
    changesSection(context),
    ...(prior.length > 0 ? [`## Reviews so far\n${reviewLines(prior)}`] : []),
    ...(instructions ? [`## Rate each area\n${instructions}`] : []),
    REPLY_RULE.replace("review", "assessment"),
  ].join("\n\n");
};

/** The last turn of a cycle when the work ends with a summary instead of a pull request. */
export const summaryPrompt = (input: {
  readonly reviews: ReadonlyArray<ReviewEntry>;
  readonly links: ReadonlyArray<string>;
  readonly autonomous: boolean;
}): string =>
  [
    `The reviewers are done. Write the summary for the user now, without changing files: what changed and why, the files changed, how it was checked, the review results below, what is left open, and links (branches, related threads${input.autonomous ? ", the decision log" : ""}).`,
    `## Review results\n${reviewLines(input.reviews)}`,
    ...(input.links.length > 0
      ? [
          `## Reviewer threads\nKeep these links as they are; they open in OM Code.\n${input.links.map((link) => `- ${link}`).join("\n")}`,
        ]
      : []),
  ].join("\n\n");

const tableCell = (text: string): string => text.replace(/\s+/g, " ").replaceAll("|", "\\|").trim();
const cell = (text: string): string => truncate(tableCell(text), 220);

const MAX_GUARD_PR_EVIDENCE_LENGTH = 180;

/** What the pull request description carries about the reviews, after its generated part. */
export const pullRequestNotes = (input: {
  readonly reviews: ReadonlyArray<ReviewEntry>;
  readonly decisionLog: string | null;
}): string => {
  const latest = new Map<string, ReviewEntry>();
  for (const entry of input.reviews) if (entry.status === "done") latest.set(entry.roleId, entry);
  if (latest.size === 0 && input.decisionLog === null) return "";
  const parts = ["## Agentic review"];
  // Leave room in the PR body for the description, findings and Guard table even for runaway reports.
  let summaryBudget = 32_000;
  for (const entry of latest.values()) {
    if (entry.roleKind === "guard") {
      parts.push(
        `**${entry.roleName}: ${verdictLabel(entry)}**`,
        [
          "| Area | Rating | Evidence |",
          "| --- | --- | --- |",
          ...GUARD_AREAS.map((area) => {
            const rating = entry.ratings.find((candidate) => candidate.area === area);
            const evidence = tableCell(rating?.evidence ?? "");
            const publishedEvidence =
              evidence.length <= MAX_GUARD_PR_EVIDENCE_LENGTH
                ? evidence
                : "See the Guard review for evidence.";
            return `| ${AREA_LABELS[area]} | ${ratingLabel(rating?.risk ?? "unknown")} | ${publishedEvidence} |`;
          }),
        ].join("\n"),
      );
      continue;
    }
    const summary = tableCell(entry.summary);
    const published =
      summary.length <= summaryBudget ? summary : "See the reviewer thread for the full summary.";
    summaryBudget -= published.length;
    const lines = [`**${entry.roleName}:** ${verdictLabel(entry)}. ${published}`];
    const rejected = input.reviews
      .filter((candidate) => candidate.roleId === entry.roleId)
      .flatMap((candidate) => candidate.responses)
      .filter((response) => response.action === "rejected");
    for (const response of rejected)
      lines.push(`- Rejected: ${cell(response.finding)} (${cell(response.reason)})`);
    for (const finding of entry.findings.filter((candidate) => candidate.blocking))
      lines.push(`- Still open: ${cell(finding.title)}`);
    parts.push(lines.join("\n"));
  }
  if (input.decisionLog !== null) parts.push(`**Decision log:** \`${input.decisionLog}\``);
  return parts.join("\n\n");
};

export const reportAgainPrompt =
  "Your turn ended without an accepted report. Do not redo the work: call `t3_submit_output` now with the report of what you found.";

// Report schemas. JSON Schema for the provider, Effect Schema to read what came back.

const severity = { type: "string", enum: ["low", "medium", "high", "critical"] } as const;

const findingSchema = {
  type: "object",
  required: ["title", "detail", "evidence", "severity", "blocking"],
  properties: {
    title: { type: "string" },
    detail: { type: "string", description: "What is wrong and why it matters." },
    evidence: {
      type: "string",
      description: "file:line, or the command you ran and what it printed.",
    },
    location: { type: "string", description: "file:line when known." },
    severity,
    blocking: {
      type: "boolean",
      description: "Whether the main agent must respond to this finding.",
    },
  },
} as const;

export const findingsReportSchema = (role: AgentRole): JsonSchema => ({
  type: "object",
  required: ["verdict", "summary", "findings", ...(role.kind === "critic" ? ["requirements"] : [])],
  properties: {
    verdict: {
      type: "string",
      enum: ["meets", "gaps"],
      description: "meets: nothing blocks. gaps: at least one blocking finding.",
    },
    summary: {
      type: "string",
      description:
        "Your verdict within your role's scope, in one or two complete sentences for the pull request.",
    },
    ...(role.kind === "critic"
      ? {
          requirements: {
            type: "array",
            items: {
              type: "object",
              required: ["requirement", "status", "evidence"],
              properties: {
                requirement: { type: "string" },
                status: { type: "string", enum: ["met", "partial", "missing"] },
                evidence: { type: "string" },
              },
            },
          },
        }
      : {}),
    findings: { type: "array", maxItems: 8, items: findingSchema },
  },
});

const ratingSchema = {
  type: "object",
  required: ["risk", "evidence"],
  properties: {
    risk: { type: "string", enum: ["low", "medium", "high", "unknown"] },
    evidence: { type: "string" },
  },
} as const;

export const guardReportSchema: JsonSchema = {
  type: "object",
  required: ["summary", "ratings"],
  properties: {
    summary: { type: "string", description: "Your assessment in two or three sentences." },
    ratings: {
      type: "object",
      required: [...GUARD_AREAS],
      properties: Object.fromEntries(GUARD_AREAS.map((area) => [area, ratingSchema])),
    },
  },
};

export const responsesSchema: JsonSchema = {
  type: "object",
  required: ["responses"],
  properties: {
    responses: {
      type: "array",
      items: {
        type: "object",
        required: ["finding", "action", "reason"],
        properties: {
          finding: { type: "string", description: "The finding's title." },
          action: { type: "string", enum: ["fixed", "rejected"] },
          reason: {
            type: "string",
            description: "How you fixed it, or why the finding is wrong or against the request.",
          },
        },
      },
    },
  },
};

const FindingsReport = Schema.Struct({
  verdict: Schema.Literals(["meets", "gaps"]),
  summary: Schema.String,
  requirements: Schema.optional(
    Schema.Array(
      Schema.Struct({
        requirement: Schema.String,
        status: Schema.Literals(["met", "partial", "missing"]),
        evidence: Schema.String,
      }),
    ),
  ),
  findings: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      detail: Schema.String,
      evidence: Schema.String,
      location: Schema.optional(Schema.NullOr(Schema.String)),
      severity: Schema.Literals(["low", "medium", "high", "critical"]),
      blocking: Schema.Boolean,
    }),
  ),
});
export const decodeFindingsReport = Schema.decodeUnknownOption(FindingsReport);

const Rating = Schema.Struct({
  risk: Schema.Literals(["low", "medium", "high", "unknown"]),
  evidence: Schema.String,
});
const GuardReport = Schema.Struct({
  summary: Schema.String,
  ratings: Schema.Struct(
    Object.fromEntries(GUARD_AREAS.map((area) => [area, Schema.optional(Rating)])) as Record<
      GuardArea,
      Schema.optional<typeof Rating>
    >,
  ),
});
export const decodeGuardReport = Schema.decodeUnknownOption(GuardReport);

export const guardRatings = (report: typeof GuardReport.Type): ReadonlyArray<GuardRating> =>
  GUARD_AREAS.map((area) => {
    const rating = report.ratings[area];
    return {
      area,
      risk: rating?.risk ?? "unknown",
      evidence: rating?.evidence ?? "Not rated.",
    };
  });

const Responses = Schema.Struct({
  responses: Schema.Array(
    Schema.Struct({
      finding: Schema.String,
      action: Schema.Literals(["fixed", "rejected"]),
      reason: Schema.String,
    }),
  ),
});
export const decodeResponses = Schema.decodeUnknownOption(Responses);
