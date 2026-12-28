import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { T, useGT } from "gt-react";

import { ScheduledRelativeLabel } from "~/components/settings/ScheduledRelativeLabel";

export function ScheduledTaskRunState({ task }: { readonly task: ScheduledTask }) {
  const gt = useGT();
  if (task.blockedByPolicy !== undefined) return task.blockedByPolicy;
  if (!task.enabled) return gt`Paused`;
  if (task.schedule.type === "webhook") return gt`Listening`;
  if (!task.nextRunAt) return gt`Not scheduled`;
  return (
    <T>
      Next run <ScheduledRelativeLabel value={task.nextRunAt} />
    </T>
  );
}
