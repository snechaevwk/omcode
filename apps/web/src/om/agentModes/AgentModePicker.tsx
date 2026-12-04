// The mode a new thread starts in, under its headline. Solo is today's single-agent thread.
import { Link } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Settings2Icon, UsersRoundIcon } from "lucide-react";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useEnvironmentQuery } from "~/state/query";

import { chooseAgentMode, useAgentModeChoice } from "./modeChoice";
import { agentModes } from "./state";

const SOLO = "solo";

export function AgentModePicker({
  draftId,
  environmentId,
}: {
  readonly draftId: string;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const document = useEnvironmentQuery(agentModes.document({ environmentId, input: {} })).data;
  const chosen = useAgentModeChoice((state) => state.byDraft[draftId] ?? null);
  if (document === null || document.modes.length === 0) return null;
  const mode = document.modes.find((candidate) => candidate.id === chosen) ?? null;
  const roles =
    mode === null
      ? []
      : document.roles.filter((role) => mode.steps.some((step) => step.role === role.id));
  return (
    <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
      <UsersRoundIcon className="size-3.5" />
      <Select
        value={mode?.id ?? SOLO}
        onValueChange={(value) =>
          chooseAgentMode(draftId, value === null || value === SOLO ? null : value)
        }
      >
        <SelectTrigger size="sm" className="w-auto min-w-36" aria-label={gt("Agent mode")}>
          <SelectValue>
            {(value: string | null) =>
              value === SOLO || value === null
                ? gt("Solo agent")
                : (document.modes.find((candidate) => candidate.id === value)?.name ??
                  gt("Solo agent"))
            }
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          <SelectItem hideIndicator value={SOLO}>
            <span className="flex flex-col">
              <span>{gt("Solo agent")}</span>
              <span className="text-xs text-muted-foreground">
                {gt("One agent, the model picked below")}
              </span>
            </span>
          </SelectItem>
          {document.modes.map((candidate) => (
            <SelectItem key={candidate.id} hideIndicator value={candidate.id}>
              <span className="flex max-w-72 flex-col">
                <span>{candidate.name}</span>
                <span className="line-clamp-2 text-xs text-muted-foreground">
                  {candidate.description}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {roles.length > 0 ? (
        <span className="flex flex-wrap items-center gap-1">
          {roles.map((role) => (
            <span
              key={role.id}
              className="flex items-center gap-1 rounded-full border border-border px-1.5 py-0.5"
            >
              <span className="size-1.5 rounded-full" style={{ backgroundColor: role.color }} />
              {role.name}
            </span>
          ))}
        </span>
      ) : null}
      <Link
        to="/settings/agent-modes"
        className="flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
      >
        <Settings2Icon className="size-3" />
        <T>Modes</T>
      </Link>
    </div>
  );
}
