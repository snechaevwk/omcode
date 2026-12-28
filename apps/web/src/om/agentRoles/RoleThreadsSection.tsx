// In the thread details panel of a thread or one of its reviewer threads: how the thread runs,
// each reviewer's thread with what it costs, and which one is at work now.
import { useNavigate } from "@tanstack/react-router";
import { formatThreadUsageInline } from "@t3tools/client-runtime/om-thread-usage";
import {
  agentRoleMainThreadId,
  DEFAULT_THREAD_SETUP,
  type ThreadSetup,
} from "@t3tools/contracts/omAgentRoles";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { ThreadDetailsControl } from "~/components/chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "~/components/chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,
} from "~/components/chat/threadDetailsPanelStyles";
import { Spinner } from "~/components/ui/spinner";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { agentRoles } from "./state";
import { ThreadSetupBar } from "./ThreadSetupBar";

export function RoleThreadsSection({
  environmentId,
  threadId,
  projectId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly projectId: ProjectId | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const mainThreadId = agentRoleMainThreadId(threadId);
  const roles = useEnvironmentQuery(agentRoles.document({ environmentId, input: {} })).data?.roles;
  const state =
    useEnvironmentQuery(agentRoles.thread({ environmentId, input: { threadId: mainThreadId } }))
      .data?.state ?? null;
  const usage = useEnvironmentQuery(
    state === null ? null : agentRoles.usage({ environmentId, input: { threadId: mainThreadId } }),
  ).data;
  const canEdit = useAtomValue(agentRoles.setThreadSetup.permissionAtom(environmentId));
  const setThreadSetup = useAtomCommand(agentRoles.setThreadSetup, {
    label: "thread setup save",
    reportFailure: false,
  });
  if (roles === undefined) return null;
  const isMain = mainThreadId === threadId;
  const change = async (setup: ThreadSetup) => {
    const owner = state?.projectId ?? projectId;
    if (owner === null) return;
    const result = await setThreadSetup({
      environmentId,
      input: { threadId: mainThreadId, projectId: owner, setup },
    });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not save the setup`,
        description: failure instanceof Error ? failure.message : String(failure),
      }),
    );
  };
  const working = new Set(
    (state?.reviews ?? [])
      .filter((entry) => entry.status === "running" && entry.threadId !== null)
      .map((entry) => entry.threadId!),
  );
  const rows: ReadonlyArray<readonly [string, string]> = [
    ["main", mainThreadId],
    ...Object.entries(state?.roleThreads ?? {}),
  ];
  return (
    <ThreadDetailsSection headingId="thread-details-agents-heading" title={gt`Agents`}>
      {isMain ? (
        <ThreadSetupBar
          className={THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS}
          roles={roles}
          setup={state?.setup ?? DEFAULT_THREAD_SETUP}
          disabled={!canEdit}
          onChange={(setup) => void change(setup)}
        />
      ) : null}
      {rows.length > 1 ? (
        <ul className="m-0 mt-1 flex list-none flex-col p-0">
          {rows.map(([roleId, rowThreadId]) => {
            const role = roles.find((candidate) => candidate.id === roleId);
            const rowUsage = usage?.roles.find((entry) => entry.threadId === rowThreadId)?.usage;
            const current = rowThreadId === threadId;
            return (
              <li key={rowThreadId}>
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="row"
                  aria-current={current ? "page" : undefined}
                  onClick={() => {
                    if (current) return;
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId, threadId: rowThreadId },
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
                    {roleId === "main" ? gt`Main agent` : (role?.name ?? roleId)}
                  </span>
                  {working.has(rowThreadId) ? (
                    <span className="flex shrink-0 items-center gap-1 text-xs text-info-foreground">
                      <Spinner size="xs" />
                      {gt({ context: "thread status" })`Working`}
                    </span>
                  ) : rowUsage ? (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatThreadUsageInline(rowUsage)}
                    </span>
                  ) : null}
                </ThreadDetailsControl>
              </li>
            );
          })}
        </ul>
      ) : null}
    </ThreadDetailsSection>
  );
}
