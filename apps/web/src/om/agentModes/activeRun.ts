// The sidebar's view of agent mode runs: a thread whose run is still going reads as working (or
// as needing you) even while the work happens in a role thread the sidebar does not list.
import type { AgentModesActiveRun, EnvironmentId } from "@t3tools/contracts";

import { useEnvironmentQuery } from "~/state/query";

import { agentModes } from "./state";

export function useActiveAgentRun(
  environmentId: EnvironmentId,
  threadId: string,
): AgentModesActiveRun | null {
  const runs = useEnvironmentQuery(agentModes.activeRuns({ environmentId, input: {} })).data?.runs;
  return runs?.find((run) => run.runId === threadId) ?? null;
}

/** The row status with the thread's run taken into account; the thread's own requests come first. */
export function withAgentRunStatus<Status extends string>(
  status: Status,
  run: AgentModesActiveRun | null,
): Status | "working" | "approval" {
  if (run === null) return status;
  if (status === "approval" || status === "input" || status === "request") return status;
  if (run.status === "waiting") return "approval";
  return status === "preparing" ? status : "working";
}
