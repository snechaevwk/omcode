/**
 * Per-project Automations (OM Code fork feature): the project's scheduled tasks,
 * with threads they start listed under the project's Automations.
 * Reuses the scheduled task engine and editor; only the framing is ours.
 */
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { omThreadStateOf, type OmThreadState } from "@t3tools/client-runtime/om-thread-states";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  CalendarClockIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useContext, useState } from "react";
import { useClientSettings } from "~/hooks/useSettings";
import { msg, T, useGT, useMessages, useLocale, Var } from "gt-react";
import { create } from "zustand";

import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { ScheduledRelativeLabel } from "~/components/settings/ScheduledRelativeLabel";
import { ScheduledTaskEditButton } from "~/components/settings/ScheduledTaskEditButton";
import {
  ScheduledTaskEditorDialog,
  scheduledTasksListAtom,
} from "~/components/settings/ScheduledTasksSettings";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";
import {
  matchesScheduledTaskScope,
  scheduleLabel,
} from "~/components/settings/scheduledTasksSettings.logic";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Switch } from "~/components/ui/switch";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { useThreadShellsForProjectRefs } from "~/state/entities";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { formatEnvironmentQueryError } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { OM_THREAD_STATE_CLASS_NAME } from "./SidebarProjectGroupHeader";
import { ScheduledTaskRunState } from "./ScheduledTaskRunState";
import { routineIndexAtom } from "./routineThreads";

interface ProjectRoutinesRequest {
  /** The Settings project key, which scopes both the list and the editor. */
  readonly projectKey: string;
  readonly title: string;
}

type RoutineRequest =
  | ProjectRoutinesRequest
  | { environmentId: EnvironmentId; task: ScheduledTask };

const useRequest = create<{ request: RoutineRequest | null; session: number }>(() => ({
  request: null,
  session: 0,
}));

export function openProjectRoutines(request: RoutineRequest) {
  useRequest.setState((state) => ({ request, session: state.session + 1 }));
}

export function RoutineThreadEditButton({
  environmentId,
  taskId,
}: {
  readonly environmentId: EnvironmentId;
  readonly taskId: ScheduledTaskId;
}) {
  const registry = useContext(RegistryContext);
  const title = useAtomValue(routineIndexAtom(environmentId))?.titles.get(taskId);
  const canEdit = useAtomValue(serverEnvironment.upsertScheduledTask.permissionAtom(environmentId));
  if (title === undefined || !canEdit) return null;
  return (
    <ScheduledTaskEditButton
      title={title}
      onEdit={() => {
        const query = registry.get(
          serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
        );
        const task = AsyncResult.getOrElse(query, () => null)?.tasks.find(
          (item) => item.id === taskId,
        );
        if (task) openProjectRoutines({ environmentId, task });
      }}
    />
  );
}

function close() {
  useRequest.setState({ request: null });
}

const ignoreScopeChange = () => {};

export function ProjectRoutinesDialogHost() {
  const request = useRequest((state) => state.request);
  const session = useRequest((state) => state.session);
  if (request === null) return null;
  return (
    <SettingsScopeProvider
      key={session}
      search={
        "task" in request ? { machine: request.environmentId } : { project: request.projectKey }
      }
      onChange={ignoreScopeChange}
    >
      {"task" in request ? (
        <ScheduledTaskEditorDialog
          initialEnvironmentId={request.environmentId}
          task={request.task}
          onClose={close}
        />
      ) : (
        <ProjectRoutinesDialog title={request.title} />
      )}
    </SettingsScopeProvider>
  );
}

const routineCreatePermissionsAtom = environmentAtomList(
  "om-routine-create-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

const STATE_LABELS: Record<OmThreadState, string> = {
  approval: msg("Waiting for approval"),
  input: msg("Waiting for input"),
  working: msg("Working"),
  failed: msg("Failed"),
  // The sidebar row's word for a finished run.
  ready: msg("Done"),
};

function ProjectRoutinesDialog({ title }: { readonly title: string }) {
  const messages = useMessages();
  const { scope, connectedEnvironments } = useSettingsScope();
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
  } | null>(null);
  const connectedIds = connectedEnvironments.map((entry) => entry.environmentId);
  const queries = useAtomValue(scheduledTasksListAtom(environmentIdsKey(connectedIds)));
  const createPermissions = useAtomValue(
    routineCreatePermissionsAtom(environmentIdsKey(connectedIds)),
  );
  const creationEnvironmentId = connectedIds.find((_id, index) => createPermissions[index]);
  const shells = useThreadShellsForProjectRefs(
    scope.members.map((member) => scopeProjectRef(member.environmentId, member.id)),
  );
  // The newest thread each routine started; a bound routine runs in its own thread.
  const latestRunByTask = new Map<string, EnvironmentThreadShell>();
  const shellById = new Map<string, EnvironmentThreadShell>();
  for (const shell of shells) {
    shellById.set(`${shell.environmentId}:${shell.id}`, shell);
    if (shell.scheduledTaskId === undefined) continue;
    const key = `${shell.environmentId}:${shell.scheduledTaskId}`;
    const latest = latestRunByTask.get(key);
    if (latest === undefined || latest.createdAt < shell.createdAt) latestRunByTask.set(key, shell);
  }

  const routines: Array<{ environmentId: EnvironmentId; task: ScheduledTask }> = [];
  const problems: string[] = [];
  let loading = false;
  for (const [index, query] of queries.entries()) {
    const environmentId = connectedIds[index]!;
    if (query._tag === "Failure") {
      problems.push(formatEnvironmentQueryError(query.cause, messages));
      continue;
    }
    const data = AsyncResult.getOrElse(query, () => null);
    if (data === null) {
      loading = true;
      continue;
    }
    for (const task of data.tasks) {
      if (matchesScheduledTaskScope(scope, environmentId, task.projectId)) {
        routines.push({ environmentId, task });
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              Automations · <Var>{title}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Run a prompt on a schedule in one thread or start a new thread each time.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {scope.kind === "unavailable" ? (
            <p className="text-sm text-muted-foreground">{scope.message}</p>
          ) : connectedIds.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>Connect the environment this project runs on to manage its automations.</T>
            </p>
          ) : routines.length === 0 && !loading ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CalendarClockIcon />
                </EmptyMedia>
                <EmptyTitle>
                  <T>No automations yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Create one to run a prompt daily, on weekdays, every few minutes, or once.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="divide-y divide-border/60">
              {routines.map(({ environmentId, task }) => (
                <RoutineRow
                  key={`${environmentId}:${task.id}`}
                  environmentId={environmentId}
                  task={task}
                  latestRun={
                    task.threadId === null
                      ? (latestRunByTask.get(`${environmentId}:${task.id}`) ?? null)
                      : (shellById.get(`${environmentId}:${task.threadId}`) ?? null)
                  }
                  onEdit={() => setEditor({ environmentId, task })}
                />
              ))}
            </ul>
          )}
          {loading ? (
            <p className="text-xs text-muted-foreground" role="status">
              <T>Loading automations…</T>
            </p>
          ) : null}
          {problems.map((problem) => (
            <p key={problem} className="text-xs text-destructive" role="status">
              <T>
                Could not load automations: <Var>{problem}</Var>
              </T>
            </p>
          ))}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" />}>
            <T>Close</T>
          </DialogClose>
          <Button
            size="sm"
            disabled={creationEnvironmentId === undefined}
            onClick={() =>
              creationEnvironmentId !== undefined &&
              setEditor({ environmentId: creationEnvironmentId, task: null })
            }
          >
            <PlusIcon />
            <T>New automation</T>
          </Button>
        </DialogFooter>
        {/* Rendered inside the popup so it nests: closing it returns to the list. */}
        {editor ? (
          <ScheduledTaskEditorDialog
            key={`${editor.environmentId}:${editor.task?.id ?? "new"}`}
            initialEnvironmentId={editor.environmentId}
            task={editor.task}
            onClose={() => setEditor(null)}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function RoutineRow({
  environmentId,
  task,
  latestRun,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly latestRun: EnvironmentThreadShell | null;
  readonly onEdit: () => void;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  const locale = useLocale();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "routine enabled",
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, { label: "routine run now" });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "routine delete",
  });
  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (action === "delete") {
      const confirmed = await requestConfirmDialog(
        gt`Delete automation "${{ title: task.title }}"?\nIt stops running. Threads it already started stay.`,
        { variant: "destructive" },
      );
      if (confirmed !== true) return;
    }
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await run({ environmentId, input: { id: task.id } })
          : await remove({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update automation`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  const runState = latestRun === null ? null : omThreadStateOf(resolveThreadListStatus(latestRun));
  // A failed run explains itself in its thread; a failed dispatch only on the task.
  const errorText =
    (runState === "failed" ? latestRun?.runtime?.lastError : null) ?? task.lastRunError;
  return (
    <li className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1">
          <p className="truncate text-sm font-medium">{task.title}</p>
          <ScheduledTaskEditButton
            title={task.title}
            disabled={busy || !canOperate}
            onEdit={onEdit}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {scheduleLabel(
            task.schedule,
            timestampFormat,
            undefined,
            task.nextRunAt,
            messages,
            locale,
          )}{" "}
          · <ScheduledTaskRunState task={task} />
        </p>
        {latestRun !== null && runState !== null ? (
          <p className="text-xs text-muted-foreground">
            <button
              type="button"
              className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => {
                close();
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId, threadId: latestRun.id },
                });
              }}
            >
              {task.threadId === null ? gt`Last run` : gt`Runs in`}{" "}
              {task.threadId === null ? (
                <ScheduledRelativeLabel value={latestRun.createdAt} />
              ) : (
                latestRun.title
              )}
            </button>
            {" · "}
            <span className={OM_THREAD_STATE_CLASS_NAME[runState]}>
              {messages(STATE_LABELS[runState])}
            </span>
          </p>
        ) : task.lastRunAt !== null ? (
          <p className="text-xs text-muted-foreground">
            <T>
              Last run <ScheduledRelativeLabel value={task.lastRunAt} />
            </T>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Not run yet</T>
          </p>
        )}
        {errorText ? (
          <p className="line-clamp-3 text-xs wrap-anywhere text-destructive">{errorText}</p>
        ) : null}
      </div>
      <Switch
        checked={task.enabled}
        disabled={busy || !canOperate}
        aria-label={
          task.enabled ? gt`Pause ${{ title: task.title }}` : gt`Resume ${{ title: task.title }}`
        }
        onCheckedChange={() => void act("toggle")}
      />
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={busy || !canOperate}
              aria-label={gt`Actions for ${{ title: task.title }}`}
            />
          }
        >
          <MoreHorizontalIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={onEdit}>
            <PencilIcon />
            <T>Edit</T>
          </MenuItem>
          {/* Webhook tasks need a request from their URL. */}
          {task.schedule.type === "webhook" ? null : (
            <MenuItem disabled={task.lastRunStatus === "running"} onClick={() => void act("run")}>
              <PlayIcon />
              <T>Run now</T>
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem onClick={() => void act("delete")}>
            <Trash2Icon />
            <T>Delete</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}
