// The sidebar's view of reviews: a thread whose reviewers or publishing are still going reads as
// working, even while the work happens in reviewer threads the sidebar does not list.
import type { AgentRolesActiveThread } from "@t3tools/contracts/omAgentRoles";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentQuery } from "~/state/query";

import { agentRoles } from "./state";

export function useActiveReview(
  environmentId: EnvironmentId,
  threadId: string,
): AgentRolesActiveThread | null {
  const threads = useEnvironmentQuery(agentRoles.active({ environmentId, input: {} })).data
    ?.threads;
  return threads?.find((entry) => entry.threadId === threadId) ?? null;
}

/** The row status with the thread's review taken into account; the thread's own state comes first. */
export function withReviewStatus<Status extends string>(
  status: Status,
  review: AgentRolesActiveThread | null,
): Status | "working" {
  if (review === null) return status;
  if (status === "approval" || status === "input" || status === "request" || status === "action")
    return status;
  return status === "preparing" ? status : "working";
}
