import { toServerClock } from "@t3tools/client-runtime/clock";
import type { AgentModeRun, EnvironmentId } from "@t3tools/contracts";

import { tickTextContent } from "~/lib/tickTextContent";

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

/** How long the run has gone on: live while it is active, until its last move once it is not. */
export function RunElapsed({
  environmentId,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: Pick<AgentModeRun, "status" | "startedAt" | "updatedAt">;
}) {
  const active = run.status === "running" || run.status === "waiting";
  const startedMs = Date.parse(run.startedAt);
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
