// How a thread runs around its main agent: plan first, autonomy, whether the work ends with a pull
// request, and its reviewers. A new thread's draft and a running thread share it.
import { useNavigate } from "@tanstack/react-router";
import type { AgentRole, ThreadSetup } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

function SetupCheckbox({
  checked,
  disabled,
  label,
  hint,
  onCheckedChange,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly hint: string;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <label className="flex cursor-pointer items-center gap-1.5 text-sm text-foreground has-disabled:cursor-not-allowed has-disabled:opacity-64" />
        }
      >
        <Checkbox checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
        {label}
      </TooltipTrigger>
      <TooltipPopup className="max-w-64">{hint}</TooltipPopup>
    </Tooltip>
  );
}

function ReviewersMenu({
  roles,
  chosen,
  disabled,
  onChange,
}: {
  readonly roles: ReadonlyArray<AgentRole>;
  readonly chosen: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (reviewers: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const names = roles.filter((role) => chosen.includes(role.id)).map((role) => role.name);
  const toggle = (id: string, on: boolean) =>
    // Kept in the order the reviewers are listed, which is the order their results show.
    onChange(
      roles
        .map((role) => role.id)
        .filter((candidate) => (candidate === id ? on : chosen.includes(candidate))),
    );
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="sm" disabled={disabled} />}
        className="min-w-0 max-w-full"
      >
        <span className="font-normal text-muted-foreground">
          <T>Reviewers:</T>
        </span>
        <span
          className={cn(
            "min-w-0 truncate font-normal",
            names.length === 0 && "text-muted-foreground",
          )}
        >
          {names.length === 0 ? gt({ context: "no reviewers chosen" })`none` : names.join(", ")}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="start" className="max-w-80">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Check the work after each turn that changes files</T>
          </MenuGroupLabel>
          {roles.map((role) => (
            <MenuCheckboxItem
              key={role.id}
              checked={chosen.includes(role.id)}
              closeOnClick={false}
              onCheckedChange={(on) => toggle(role.id, on)}
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{role.name}</span>
                {role.description.trim() === "" ? null : (
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {role.description}
                  </span>
                )}
              </span>
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={() => void navigate({ to: "/settings/reviewers" })}>
          <T>Manage reviewers…</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function ThreadSetupBar({
  roles,
  setup,
  disabled = false,
  className,
  onChange,
}: {
  readonly roles: ReadonlyArray<AgentRole>;
  readonly setup: ThreadSetup;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onChange: (setup: ThreadSetup) => void;
}) {
  const gt = useGT();
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5", className)}>
      <SetupCheckbox
        checked={setup.plan}
        disabled={disabled}
        label={gt`Plan first`}
        hint={gt`The agent writes a plan with a "done when" list before it changes code, and waits for your approval unless Autonomous is on. It may hand independent parts to subagents.`}
        onCheckedChange={(plan) => onChange({ ...setup, plan })}
      />
      <SetupCheckbox
        checked={setup.autonomous}
        disabled={disabled}
        label={gt`Autonomous`}
        hint={gt`Agents decide instead of asking you, and log their decisions in docs/decisions in the checkout.`}
        onCheckedChange={(autonomous) => onChange({ ...setup, autonomous })}
      />
      <SetupCheckbox
        checked={setup.outcome === "pull_request"}
        disabled={disabled}
        label={gt`Pull request`}
        hint={gt`When the work is done and reviewed, OM Code commits it, pushes the branch and opens a pull request. Off: the agent ends with a summary.`}
        onCheckedChange={(on) => onChange({ ...setup, outcome: on ? "pull_request" : "summary" })}
      />
      <ReviewersMenu
        roles={roles}
        chosen={setup.reviewers}
        disabled={disabled}
        onChange={(reviewers) => onChange({ ...setup, reviewers })}
      />
    </div>
  );
}
