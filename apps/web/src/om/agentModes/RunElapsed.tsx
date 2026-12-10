import { toServerClock } from "@t3tools/client-runtime/clock";
import { type AgentModeRun, agentModeRoundStartedAt, type EnvironmentId } from "@t3tools/contracts";

import { tickTextContent } from "~/lib/tickTextContent";

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/**
 * How long the run's current round has gone on: live while it is active, until its last move once
 * it is not. A follow-up starts a new round, so days between rounds do not count.
 */
export function RunElapsed({
  environmentId,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Pick<AgentModeRun, "status" | "startedAt" | "updatedAt" | "followUps">;
}) {
  const active = run.status === "running" || run.status === "waiting";
  const startedMs = Date.parse(agentModeRoundStartedAt(run));
  const endedMs = Date.parse(run.updatedAt);
  return (
    <span
      className="tabular-nums"
      ref={tickTextContent(
        (nowMs) =>
          formatDuration((active ? toServerClock(environmentId, nowMs) : endedMs) - startedMs),
        active,
      )}
    />
  );
}
