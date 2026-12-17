import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { AsyncResult, Atom } from "effect/reactivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { serverEnvironment } from "~/state/server";

// A run changes timestamps and status frequently. Only a title or binding change matters here.
export const routineIndexAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.map(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }), (result) => {
    const data = AsyncResult.getOrElse(result, () => null);
    if (!data) return null;
    const titles = new Map<ScheduledTaskId, string>();
    const destinations = new Set<ThreadId>();
    for (const task of data.tasks) {
      titles.set(task.id, task.title);
      if (task.threadId && task.enabled && task.schedule.type !== "once") {
        destinations.add(task.threadId);
      }
    }
    return { environmentId, titles, destinations };
  }).pipe(Atom.withEquality(Equal.equals)),
);

const routineIndexes = environmentAtomList("om-routine-threads", routineIndexAtom);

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
