// In the thread details panel of a run's lead thread or one of its role threads: every thread the
// run uses, which one is working now, and a way to open each.
import { useNavigate } from "@tanstack/react-router";
import { formatThreadUsageInline } from "@t3tools/client-runtime/om-thread-usage";
import { type AgentModeRun, agentModeRunIdOf, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";

import { agentModes } from "./state";

export function AgentRunThreadsSection({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const runId = agentModeRunIdOf(threadId);
  const run =
    useEnvironmentQuery(agentModes.run({ environmentId, input: { runId } })).data?.run ?? null;
  if (run === null) return null;
  return <RunThreads environmentId={environmentId} run={run} threadId={threadId} />;
}

function RunThreads({
  environmentId,
  run,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: AgentModeRun;
  readonly threadId: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const usage = useEnvironmentQuery(
    agentModes.runUsage({ environmentId, input: { runId: run.runId } }),
  ).data;
  const step = run.mode.steps.find((candidate) => candidate.id === run.current);
  const running = run.status === "running";
  // An action step works in no role's thread, except opening a pull request in the lead's.
  const workingThread = !running
    ? null
    : step?.kind === "agent"
      ? (run.roleThreads[step.role ?? ""] ?? null)
      : step?.action === "open_pr"
        ? run.runId
        : null;
  // The thread the run started in first, then the roles in the order the run lists them.
  const rank = ([roleId, roleThreadId]: readonly [string, string]) =>
    roleThreadId === run.runId ? -1 : run.roles.findIndex((role) => role.id === roleId);
  const rows = Object.entries(run.roleThreads).toSorted((left, right) => rank(left) - rank(right));
  return (
    <ThreadDetailsSection
      headingId="thread-details-agent-run-heading"
      title={gt`Agent mode · ${{ mode: run.mode.name }}`}
    >
      <ul className="m-0 flex list-none flex-col p-0">
        {rows.map(([roleId, roleThreadId]) => {
          const role = run.roles.find((candidate) => candidate.id === roleId);
          const roleUsage = usage?.roles.find((entry) => entry.threadId === roleThreadId)?.usage;
          const current = roleThreadId === threadId;
          const needsYou = run.status === "waiting" && roleThreadId === run.runId;
          return (
            <li key={roleId}>
              <ThreadDetailsControl
                size="sm"
                variant="ghost"
                part="row"
                aria-current={current ? "page" : undefined}
                onClick={() => {
                  if (current) return;
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: { environmentId, threadId: roleThreadId },
                  });
                }}
              >
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: role?.color ?? "var(--color-muted-foreground)" }}
                />
                <span
                  className={cn(
                    THREAD_DETAILS_PANEL_LABEL_CLASS,
                    "min-w-0 flex-1 truncate",
                    current && "font-semibold text-foreground",
                  )}
                >
                  {role?.name ?? roleId}
                  {roleThreadId === run.runId ? (
                    <span className="ml-1.5 font-normal text-muted-foreground">
                      {gt({ context: "agent mode: the thread the run started in" })`main`}
                    </span>
                  ) : null}
                </span>
                {workingThread === roleThreadId ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-info-foreground">
                    <Spinner size="xs" />
                    {gt({ context: "thread status" })`Working`}
                  </span>
                ) : needsYou ? (
                  <span className="shrink-0 text-xs text-warning-foreground">{gt`Needs you`}</span>
                ) : roleUsage ? (
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatThreadUsageInline(roleUsage)}
                  </span>
                ) : null}
              </ThreadDetailsControl>
            </li>
          );
        })}
        {running && step?.kind === "action" && step.action === "run_tests" ? (
          <li
            className={cn(
              "flex h-8 items-center text-sm text-muted-foreground",
              THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
            )}
          >
            <Spinner size="xs" />
            {gt`Running tests`}
          </li>
        ) : null}
      </ul>
    </ThreadDetailsSection>
  );
}
