// How a thread runs around its main agent, as toggles: plan first, its reviewers, autonomy, and
// whether the work ends with a pull request. A new thread's draft and a running thread share it.
import { Link } from "@tanstack/react-router";
import { type AgentRole, reviewerRoles, type ThreadSetup } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon, ListChecksIcon, Settings2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

function SetupToggle({
  pressed,
  disabled,
  label,
  hint,
  onPressedChange,
  children,
}: {
  readonly pressed: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly hint: string;
  readonly onPressedChange: (pressed: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            variant="outline"
            size="xs"
            aria-label={label}
            pressed={pressed}
            disabled={disabled}
            onPressedChange={onPressedChange}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup className="max-w-64">{hint}</TooltipPopup>
    </Tooltip>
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
  const reviewers = reviewerRoles(roles);
  const toggleReviewer = (id: string, on: boolean) =>
    onChange({
      ...setup,
      // Kept in the order the roles are listed, which is the order their results show.
      reviewers: reviewers
        .map((role) => role.id)
        .filter((candidate) => (candidate === id ? on : setup.reviewers.includes(candidate))),
    });
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <SetupToggle
        pressed={setup.plan}
        disabled={disabled}
        label={gt`Plan first`}
        hint={gt`The agent writes a plan with a "done when" list first, and may hand independent parts to implementers.`}
        onPressedChange={(plan) => onChange({ ...setup, plan })}
      >
        <ListChecksIcon />
        {gt`Plan first`}
      </SetupToggle>
      {reviewers.map((role) => (
        <SetupToggle
          key={role.id}
          pressed={setup.reviewers.includes(role.id)}
          disabled={disabled}
          label={role.name}
          hint={role.description}
          onPressedChange={(on) => toggleReviewer(role.id, on)}
        >
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: role.color }}
          />
          {role.name}
        </SetupToggle>
      ))}
      <SetupToggle
        pressed={setup.autonomous}
        disabled={disabled}
        label={gt`Autonomous`}
        hint={gt`Agents decide instead of asking you, and log their decisions in docs/decisions in the checkout.`}
        onPressedChange={(autonomous) => onChange({ ...setup, autonomous })}
      >
        <BotIcon />
        {gt`Autonomous`}
      </SetupToggle>
      <SetupToggle
        pressed={setup.outcome === "pull_request"}
        disabled={disabled}
        label={gt`Pull request`}
        hint={gt`When the work is done and reviewed, OM Code commits it, pushes the branch and opens a pull request. Off: the agent ends with a summary.`}
        onPressedChange={(on) => onChange({ ...setup, outcome: on ? "pull_request" : "summary" })}
      >
        <PullRequestGlyph.pullRequest />
        {gt`Pull request`}
      </SetupToggle>
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              to="/settings/agent-roles"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={gt`Agent roles settings`}
            />
          }
        >
          <Settings2Icon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup>{gt`Models and instructions for each role`}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
