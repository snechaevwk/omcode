// Whether a message in the thread of an agent mode run that ended runs the flow again. A finished
// run does by default and a failed or aborted one does not; the run panel's switch overrides it.
import type { AgentModeRun, EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { create } from "zustand";

import { useEnvironmentQuerySelector } from "~/state/query";

import { agentModes } from "./state";

const useFollowUpChoice = create<{ readonly byRun: Readonly<Record<string, boolean>> }>(() => ({
  byRun: {},
}));

export function chooseFollowUp(runId: string, on: boolean) {
  useFollowUpChoice.setState((state) => ({ byRun: { ...state.byRun, [runId]: on } }));
}

const ended = (status: AgentModeRun["status"] | null) =>
  status === "completed" || status === "failed" || status === "cancelled";

/** Null while the run goes on or the thread has none: messages then go to the thread as usual. */
export function useFollowUpChoiceFor(runId: string, status: AgentModeRun["status"]) {
  const chosen = useFollowUpChoice((state) => state.byRun[runId]);
  return ended(status) ? (chosen ?? status === "completed") : null;
}

/** Whether the next message sent in `threadId` runs its agent mode's flow again. */
export function useSendsAgentModeFollowUp(
  environmentId: EnvironmentId,
  threadId: string | null,
): boolean {
  const status = useEnvironmentQuerySelector(
    threadId === null ? null : agentModes.run({ environmentId, input: { runId: threadId } }),
    (result) => AsyncResult.getOrElse(result, () => null)?.run?.status ?? null,
  );
  const chosen = useFollowUpChoice((state) =>
    threadId === null ? undefined : state.byRun[threadId],
  );
  return ended(status) && (chosen ?? status === "completed");
}
