import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { serverEnvironment } from "~/state/server";

// Ignore run timestamps and status so sidebar consumers update only when the index changes.
export const routineIndexAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }), (result) => {
    const data = AsyncResult.getOrElse(result, () => null);
    if (!data) return null;
    const titles = new Map<ScheduledTaskId, string>();
    const destinations = new Set<ThreadId>();
    const projectIds = new Set<ProjectId>();
    for (const task of data.tasks) {
      titles.set(task.id, task.title);
      projectIds.add(task.projectId);
      if (task.threadId && task.enabled && task.schedule.type !== "once") {
        destinations.add(task.threadId);
      }
    }
    return { environmentId, titles, destinations, projectIds };
  }).pipe(Atom.withEquality(Equal.equals)),
);

const routineIndexes = environmentAtomList("om-routine-threads", routineIndexAtom);

export function useProjectsWithRoutines(environmentIds: readonly EnvironmentId[]) {
  const indexes = useAtomValue(routineIndexes(environmentIdsKey(environmentIds)));
  const projects = new Set<string>();
  for (const index of indexes) {
    if (index === null) continue;
    for (const projectId of index.projectIds) {
      projects.add(scopedProjectKey(scopeProjectRef(index.environmentId, projectId)));
    }
  }
  return projects;
}

export function useRoutineDestinations(threads: readonly EnvironmentThreadShell[]) {
  const environments = new Set<EnvironmentId>();
  for (const thread of threads) {
    if (thread.scheduledTaskId !== undefined) environments.add(thread.environmentId);
  }
  // Settle queues offline. Keep the same cached task list as the menu and keyboard shortcut.
  const indexes = useAtomValue(routineIndexes(environmentIdsKey([...environments].sort())));
  return new Map(
    indexes.flatMap((index) => (index ? [[index.environmentId, index.destinations] as const] : [])),
  );
}

// A routine owns the thread it started only while it keeps posting there. Older runs,
// paused routines and ordinary chats with an attached reminder can still be settled.
export function canSettleRun(
  thread: EnvironmentThreadShell,
  destinations?: ReadonlyMap<EnvironmentId, ReadonlySet<ThreadId>>,
) {
  if (thread.scheduledTaskId === undefined || thread.settledOverride === "settled") return true;
  const active = destinations
    ? destinations.get(thread.environmentId)
    : appAtomRegistry.get(routineIndexAtom(thread.environmentId))?.destinations;
  return active?.has(thread.id) === false;
}
