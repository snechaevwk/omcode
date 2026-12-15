// Above the composer of a thread with reviewers: what they found, the Guard's ratings, the pull
// request, and the buttons for a review that waits for you.
import { useNavigate } from "@tanstack/react-router";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatThreadUsageInline } from "@t3tools/client-runtime/om-thread-usage";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type AgentRolesControlInput,
  type EnvironmentId,
  GUARD_AREAS,
  type GuardArea,
  type GuardRisk,
  isThreadReviewBusy,
  type RequirementCheck,
  type ReviewEntry,
  type ReviewSeverity,
  type ThreadReviewState,
} from "@t3tools/contracts";
import { type Msg, msg, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, ShieldCheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { agentRoles } from "./state";

const AREA_LABELS: Record<GuardArea, string> = {
  production_impact: msg("Production impact"),
  security: msg("Security"),
  verification: msg("Verification"),
  docs_clarity: msg("Docs and clarity"),
  alignment: msg("Alignment"),
};

const RISK_LABELS: Record<GuardRisk, string | Msg> = {
  low: msg({ context: "risk level" })`low`,
  medium: msg({ context: "risk level" })`medium`,
  high: msg({ context: "risk level" })`high`,
  unknown: msg({ context: "risk level" })`unknown`,
};

const REQUIREMENT_LABELS: Record<RequirementCheck["status"], string | Msg> = {
  met: msg({ context: "requirement status" })`met`,
  partial: msg({ context: "requirement status" })`partial`,
  missing: msg({ context: "requirement status" })`missing`,
};

const SEVERITY_LABELS: Record<ReviewSeverity, string | Msg> = {
  low: msg({ context: "finding severity" })`low`,
  medium: msg({ context: "finding severity" })`medium`,
  high: msg({ context: "finding severity" })`high`,
  critical: msg({ context: "finding severity" })`critical`,
};

const RISK_CLASS: Record<GuardRisk, string> = {
  low: "text-success-foreground",
  medium: "text-warning-foreground",
  high: "text-destructive-foreground",
  unknown: "text-muted-foreground",
};

const VERDICT_CLASS: Record<NonNullable<ReviewEntry["verdict"]>, string> = {
  meets: "text-success-foreground",
  gaps: "text-warning-foreground",
  ship: "text-success-foreground",
  ship_with_notes: "text-warning-foreground",
  hold: "text-destructive-foreground",
};

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

function Elapsed({
  environmentId,
  startedAt,
}: {
  readonly environmentId: EnvironmentId;
  readonly startedAt: string;
}) {
  const startedMs = Date.parse(startedAt);
  return (
    <span
      className="tabular-nums"
      ref={tickTextContent(
        (nowMs) => formatDuration(toServerClock(environmentId, nowMs) - startedMs),
        true,
      )}
    />
  );
}

function useVerdictLabel() {
  const gt = useGT();
  return (entry: ReviewEntry): string => {
    if (entry.status === "running") return gt`Reviewing`;
    if (entry.status === "failed") return gt`Failed`;
    if (entry.status === "cancelled") return gt`Stopped`;
    switch (entry.verdict) {
      case "meets":
        return gt`Meets the request`;
      case "gaps":
        return gt`Found gaps`;
      case "ship":
        return gt`Ship`;
      case "ship_with_notes":
        return gt`Ship with notes`;
      case "hold":
        return gt`Hold`;
      default:
        return gt`Done`;
    }
  };
}

export function ReviewPanel({
  environmentId,
  threadId,
  onSendFixRequest,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly onSendFixRequest: ((text: string) => Promise<void>) | undefined;
}) {
  const state =
    useEnvironmentQuery(agentRoles.thread({ environmentId, input: { threadId } })).data?.state ??
    null;
  if (state === null) return null;
  const nothingYet =
    state.reviews.length === 0 &&
    state.status === "idle" &&
    state.pullRequest === null &&
    state.detail === null;
  if (nothingYet) return null;
  return <Panel environmentId={environmentId} state={state} onSendFixRequest={onSendFixRequest} />;
}

function Panel({
  environmentId,
  state,
  onSendFixRequest,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: ThreadReviewState;
  readonly onSendFixRequest: ((text: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submittedHoldKey, setSubmittedHoldKey] = useState<string | null>(null);
  const usage = useEnvironmentQuery(
    agentRoles.usage({ environmentId, input: { threadId: state.threadId } }),
  ).data;
  const control = useAtomCommand(agentRoles.control, {
    label: "agent roles control",
    reportFailure: false,
  });
  const act = async (action: AgentRolesControlInput["action"]) => {
    setBusy(true);
    const result = await control({ environmentId, input: { threadId: state.threadId, action } });
    setBusy(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not update thread steps`,
        description: failure instanceof Error ? failure.message : String(failure),
      }),
    );
  };
  const openThread = (threadId: string) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });

  const working = isThreadReviewBusy(state.status);
  const pullRequestStep = state.setup.outcome === "pull_request";
  const hasReviewers = state.setup.reviewers.length > 0;
  const current = state.reviews.filter((entry) => entry.cycle === state.cycle);
  const earlier = state.reviews.filter((entry) => entry.cycle !== state.cycle);
  const heldReview =
    state.status === "waiting" && onSendFixRequest !== undefined
      ? current.findLast((entry) => entry.roleKind === "guard" && entry.verdict === "hold")
      : undefined;
  const holdKey =
    heldReview === undefined
      ? null
      : JSON.stringify([environmentId, state.threadId, heldReview.id]);
  const fixRequested = holdKey !== null && submittedHoldKey === holdKey;
  const blockers =
    heldReview === undefined
      ? []
      : GUARD_AREAS.map(
          (area) =>
            heldReview.ratings.find((rating) => rating.area === area) ?? {
              area,
              risk: "unknown" as const,
              evidence: "Not rated.",
            },
        ).filter(({ risk }) => risk === "high" || risk === "unknown");
  const hasHighRisk = blockers.some(({ risk }) => risk === "high");
  const hasUnknownRisk = blockers.some(({ risk }) => risk === "unknown");
  const requestFixes = async () => {
    if (!onSendFixRequest || !heldReview || busy || fixRequested) return;
    const request = [
      "Please address the findings that caused the Guard to hold this change. Verify the evidence against the current work, fix the issues that still apply, and explain anything you could not resolve.",
      heldReview.summary.trim(),
      blockers
        .map(({ area, risk, evidence }) => `- ${AREA_LABELS[area]} (${risk}): ${evidence.trim()}`)
        .join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
    setBusy(true);
    await onSendFixRequest(request).then(
      // The review subscription can still show the hold after the send is accepted.
      () => setSubmittedHoldKey(holdKey),
      (error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not request fixes`,
            description: error instanceof Error ? error.message : String(error),
          }),
        );
      },
    );
    setBusy(false);
  };
  const statusText: Record<ThreadReviewState["status"], string> = {
    idle: pullRequestStep || state.pullRequest !== null ? gt`Pull request` : gt`Agent reviews`,
    reviewing: gt`Reviewing`,
    fixing: gt`Main agent is fixing findings`,
    publishing: pullRequestStep ? gt`Preparing pull request` : gt`Finishing thread steps`,
    waiting: gt`Waiting for you`,
    failed: gt`Thread step failed`,
  };
  return (
    <div className="mb-2 rounded-xl border border-border bg-card/95 text-sm shadow-xs backdrop-blur">
      <button
        type="button"
        className="grid w-full cursor-pointer grid-cols-[auto_auto_minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 px-3 py-2 text-left"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDownIcon className="mt-0.5 size-4 self-start" />
        ) : (
          <ChevronRightIcon className="mt-0.5 size-4 self-start" />
        )}
        <ShieldCheckIcon className="mt-0.5 size-4 self-start text-muted-foreground" />
        <span
          className={cn(
            "font-medium",
            state.status === "waiting" && "text-warning-foreground",
            state.status === "failed" && "text-destructive-foreground",
          )}
        >
          {statusText[state.status]}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {usage?.total ? formatThreadUsageInline(usage.total) : null}
          {working && state.startedAt !== null ? (
            <>
              {usage?.total ? " · " : null}
              <Elapsed environmentId={environmentId} startedAt={state.startedAt} />
            </>
          ) : null}
        </span>
        <ReviewerSummary
          reviews={state.reviews}
          cycle={state.cycle}
          idle={state.status === "idle"}
        />
      </button>
      {state.status === "waiting" || state.pullRequest !== null || state.detail !== null ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
          {state.detail !== null ? (
            <p
              className={cn(
                "min-w-0 flex-1",
                state.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
              )}
            >
              {state.detail}
            </p>
          ) : null}
          {state.pullRequest !== null ? (
            <a
              href={state.pullRequest.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-primary hover:underline"
            >
              {state.pullRequest.draft ? gt`View draft pull request` : gt`View pull request`}
              <ExternalLinkIcon className="size-3.5" />
            </a>
          ) : null}
          {state.status === "waiting" ? (
            <span className="flex flex-wrap gap-1.5">
              {blockers.length > 0 ? (
                <Button
                  size="xs"
                  disabled={busy || fixRequested}
                  onClick={() => void requestFixes()}
                >
                  {hasHighRisk && hasUnknownRisk ? (
                    <T>Fix high and unknown risks</T>
                  ) : hasHighRisk ? (
                    <T>Fix high risks</T>
                  ) : (
                    <T>Investigate unknown risks</T>
                  )}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant={blockers.length === 0 ? "default" : "outline"}
                disabled={busy}
                onClick={() => void act("publish")}
              >
                <T>Open pull request</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void act("publish_draft")}
              >
                <T>Open as draft</T>
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
      {expanded ? (
        // Capped, so long findings scroll here and the thread above stays in view.
        <div className="max-h-[45dvh] space-y-3 overflow-y-auto overscroll-contain border-t border-border px-3 pt-2 pb-3">
          <div className="flex flex-wrap gap-1.5">
            {working || state.status === "waiting" ? (
              <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("stop")}>
                {state.status === "publishing" || state.status === "waiting" ? (
                  <T>Stop thread steps</T>
                ) : (
                  <T>Stop review</T>
                )}
              </Button>
            ) : hasReviewers || pullRequestStep ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void act("review")}
              >
                {hasReviewers && pullRequestStep ? (
                  <T>Review and open pull request</T>
                ) : hasReviewers ? (
                  <T>Run agent review</T>
                ) : (
                  <T>Run pull request step</T>
                )}
              </Button>
            ) : null}
          </div>
          {current.toReversed().map((entry) => (
            <EntryCard key={entry.id} entry={entry} onOpen={openThread} />
          ))}
          {usage != null && usage.roles.length > 1 ? (
            <div className="space-y-0.5 text-xs text-muted-foreground">
              {usage.roles.map((role) =>
                role.usage === null ? null : (
                  <p key={role.threadId} className="tabular-nums">
                    {role.roleName}: {formatThreadUsageInline(role.usage)}
                  </p>
                ),
              )}
            </div>
          ) : null}
          {earlier.length > 0 ? <EarlierReviews entries={earlier} onOpen={openThread} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function ReviewerSummary({
  reviews,
  cycle,
  idle,
}: {
  readonly reviews: readonly ReviewEntry[];
  readonly cycle: number;
  readonly idle: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const verdictLabel = useVerdictLabel();
  const current = reviews.filter((entry) => entry.cycle === cycle);
  // The latest look of each reviewer this cycle, in the order they first reviewed.
  const latest = [...new Map(current.map((entry) => [entry.roleId, entry])).values()];
  if (latest.length === 0) return null;
  const completed = idle ? latest.filter((entry) => entry.status === "done") : [];
  const reviewers =
    completed.length > 0
      ? new Intl.ListFormat(locale).format(completed.map((entry) => entry.roleName))
      : null;
  return (
    <span className="col-start-3 col-end-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs wrap-anywhere text-muted-foreground">
      {reviewers !== null ? <span>{gt`Changes reviewed by ${{ reviewers }}`}</span> : null}
      {latest
        .filter((entry) => reviewers === null || entry.status !== "done")
        .map((entry) => (
          <span key={entry.roleId} className="flex min-w-0 items-center gap-1">
            {entry.status === "running" ? <Spinner size="xs" /> : null}
            <span>
              {entry.roleName}:{" "}
              <span className={entry.verdict === null ? undefined : VERDICT_CLASS[entry.verdict]}>
                {verdictLabel(entry)}
              </span>
            </span>
          </span>
        ))}
    </span>
  );
}

function SectionTitle({ children }: { readonly children: ReactNode }) {
  return <p className="text-xs font-medium text-muted-foreground">{children}</p>;
}

function EntryCard({
  entry,
  onOpen,
}: {
  readonly entry: ReviewEntry;
  readonly onOpen: (threadId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const verdictLabel = useVerdictLabel();
  const blocking = entry.findings.filter((finding) => finding.blocking);
  const other = entry.findings.filter((finding) => !finding.blocking);
  return (
    <div className="space-y-2 rounded-lg border border-border/70 p-2.5">
      <div className="flex items-center gap-2">
        <span className="font-medium">{entry.roleName}</span>
        <span className="text-xs text-muted-foreground">
          {entry.round > 1 ? gt`check ${{ round: entry.round }}` : null}
        </span>
        <span
          className={cn(
            "text-xs",
            entry.verdict === null ? "text-muted-foreground" : VERDICT_CLASS[entry.verdict],
          )}
        >
          {verdictLabel(entry)}
        </span>
        {entry.threadId !== null ? (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            onClick={() => onOpen(entry.threadId!)}
          >
            <T>Open thread</T>
          </Button>
        ) : null}
      </div>
      {entry.summary.trim() !== "" ? (
        <p className="text-muted-foreground">{entry.summary}</p>
      ) : null}
      {entry.ratings.length > 0 ? (
        <table className="w-full text-xs">
          <tbody>
            {GUARD_AREAS.map((area) => {
              const rating = entry.ratings.find((candidate) => candidate.area === area);
              return (
                <tr key={area} className="align-top">
                  <td className="py-0.5 pr-2 whitespace-nowrap text-muted-foreground">
                    {m(AREA_LABELS[area])}
                  </td>
                  <td
                    className={cn(
                      "py-0.5 pr-2 font-medium whitespace-nowrap",
                      RISK_CLASS[rating?.risk ?? "unknown"],
                    )}
                  >
                    {m(RISK_LABELS[rating?.risk ?? "unknown"])}
                  </td>
                  <td className="py-0.5 text-muted-foreground">{rating?.evidence}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {entry.requirements.length > 0 ? (
        <div className="space-y-0.5">
          <SectionTitle>
            <T>Requirements</T>
          </SectionTitle>
          <ul className="space-y-0.5 text-xs">
            {entry.requirements.map((requirement) => (
              <li key={requirement.requirement}>
                <span
                  className={cn(
                    "mr-1.5 font-medium",
                    requirement.status === "met"
                      ? "text-success-foreground"
                      : requirement.status === "partial"
                        ? "text-warning-foreground"
                        : "text-destructive-foreground",
                  )}
                >
                  {m(REQUIREMENT_LABELS[requirement.status])}
                </span>
                {requirement.requirement}
                {requirement.evidence ? (
                  <span className="text-muted-foreground"> · {requirement.evidence}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {[...blocking, ...other].length > 0 ? (
        <div className="space-y-1">
          <SectionTitle>
            <T>Findings</T>
          </SectionTitle>
          <ul className="space-y-1.5 text-xs">
            {[...blocking, ...other].map((finding) => (
              <li key={finding.title}>
                <p>
                  <span
                    className={cn(
                      "mr-1.5 font-medium",
                      finding.blocking ? "text-destructive-foreground" : "text-muted-foreground",
                    )}
                  >
                    {finding.blocking ? gt`blocking` : m(SEVERITY_LABELS[finding.severity])}
                  </span>
                  <span className="font-medium">{finding.title}</span>
                  {finding.location ? (
                    <span className="ml-1.5 font-mono text-muted-foreground">
                      {finding.location}
                    </span>
                  ) : null}
                </p>
                <p className="text-muted-foreground">{finding.detail}</p>
                {finding.evidence ? (
                  <p className="text-muted-foreground">
                    <T>Evidence:</T> {finding.evidence}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {entry.responses.length > 0 ? (
        <div className="space-y-0.5">
          <SectionTitle>
            <T>Main agent's answers</T>
          </SectionTitle>
          <ul className="space-y-0.5 text-xs">
            {entry.responses.map((response) => (
              <li key={`${response.finding}:${response.action}`}>
                <span
                  className={cn(
                    "mr-1.5 font-medium",
                    response.action === "fixed"
                      ? "text-success-foreground"
                      : "text-warning-foreground",
                  )}
                >
                  {response.action === "fixed" ? gt`fixed` : gt`rejected`}
                </span>
                {response.finding}
                {response.reason ? (
                  <span className="text-muted-foreground"> · {response.reason}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function EarlierReviews({
  entries,
  onOpen,
}: {
  readonly entries: ReadonlyArray<ReviewEntry>;
  readonly onOpen: (threadId: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        {gt`Earlier reviews (${{ count: entries.length }})`}
      </button>
      {open
        ? entries
            .toReversed()
            .map((entry) => <EntryCard key={entry.id} entry={entry} onOpen={onOpen} />)
        : null}
    </div>
  );
}
