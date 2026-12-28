import { useAtomValue } from "@effect/atom-react";
import { settlePromise, type AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { UsageAccessPrompt } from "@t3tools/client-runtime/state/usage-access";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDayAwareTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import {
  resolveSidebarUsageLimits,
  type SidebarUsageLimitOption,
  type SidebarUsageLimitsPresentation,
} from "./SidebarUsageLimits.logic";

type LimitWindow = ReturnType<typeof resolveSidebarUsageLimits>["fiveHour"];

function accountOptionLabel(option: SidebarUsageLimitOption) {
  return [
    ...new Set(
      [option.instanceLabel, option.accountLabel, option.email, option.environmentLabel].filter(
        Boolean,
      ),
    ),
  ].join(" · ");
}

function UsageRings({
  fiveHour,
  weekly,
  stale,
}: {
  fiveHour: LimitWindow;
  weekly: LimitWindow;
  stale: boolean;
}) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" strokeWidth="2">
        {[
          { radius: 9.5, window: fiveHour, color: "text-info" },
          { radius: 5.5, window: weekly, color: "text-success" },
        ].map(({ radius, window, color }) => (
          <g key={radius} transform="rotate(-90 12 12)">
            <circle
              cx="12"
              cy="12"
              r={radius}
              pathLength="100"
              stroke="currentColor"
              className="text-sidebar-muted-foreground/30"
            />
            {window !== null ? (
              <circle
                cx="12"
                cy="12"
                r={radius}
                pathLength="100"
                stroke="currentColor"
                strokeDasharray={`${window.remainingPercent} 100`}
                className={stale ? "text-sidebar-muted-foreground/60" : color}
              />
            ) : null}
          </g>
        ))}
      </svg>
    </span>
  );
}

export function useSidebarUsageLimitsSelection(
  presentations: ReadonlyMap<EnvironmentId, SidebarUsageLimitsPresentation>,
  primaryEnvironmentId: EnvironmentId | null,
) {
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const limits = resolveSidebarUsageLimits({
    presentations,
    primaryEnvironmentId,
    selectedKey,
    now,
  });
  if (limits.selected !== null && limits.selected.key !== selectedKey)
    setSelectedKey(limits.selected.key);
  return { limits, now, setSelectedKey };
}

export function SidebarUsageLimits() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const selection = useSidebarUsageLimitsSelection(presentations, primaryEnvironmentId);
  const environmentId = selection.limits.selected?.environmentId ?? null;
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const canSetUp = useAtomValue(
    serverEnvironment.mutateProviderInstance.permissionAtom(environmentId),
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  return (
    <SidebarUsageLimitsPopover
      {...selection}
      canRefresh={canRefresh}
      canSetUp={canSetUp}
      refreshProviders={refreshProviders}
    />
  );
}

export function SidebarUsageLimitsPopover({
  limits,
  now,
  setSelectedKey,
  canRefresh,
  canSetUp,
  refreshProviders,
}: ReturnType<typeof useSidebarUsageLimitsSelection> & {
  readonly canRefresh: boolean;
  readonly canSetUp: boolean;
  readonly refreshProviders: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly limitsOnly: true; readonly fresh: boolean };
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const descriptionId = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { selected, fiveHour, weekly } = limits;
  const environmentId = selected?.environmentId ?? null;
  const connected = selected?.connectionPhase === "connected";
  const needsAccess = limits.status === "access-required";
  const [open, setOpen] = useState(false);
  const [accessPrompt, setAccessPrompt] = useState<UsageAccessPrompt | null>(null);
  const [refreshState, setRefreshState] = useState<{
    environmentId: EnvironmentId | null;
    pending: boolean;
    failed: boolean;
    checkedAt: string | null;
  }>({ environmentId: null, pending: false, failed: false, checkedAt: null });
  const refreshing = refreshState.environmentId === environmentId && refreshState.pending;
  const refreshFailed =
    refreshState.environmentId === environmentId &&
    refreshState.checkedAt === limits.checkedAt &&
    refreshState.failed;
  const requestRefresh = (automatic: boolean) =>
    environmentId !== null && connected && canRefresh && !needsAccess
      ? refreshUsageLimits(
          environmentId,
          () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: !automatic } }),
          automatic,
        )
      : Promise.resolve(undefined);
  const refresh = async () => {
    if (environmentId === null || !connected || !canRefresh || needsAccess) return;
    setRefreshState({ environmentId, pending: true, failed: false, checkedAt: limits.checkedAt });
    const result = await settlePromise(() => requestRefresh(false));
    const failed = !AsyncResult.isSuccess(result) || result.value?._tag === "Failure";
    setRefreshState((current) =>
      current.environmentId === environmentId ? { ...current, pending: false, failed } : current,
    );
  };
  const autoRefresh = useEffectEvent(() => {
    void settlePromise(() => requestRefresh(true));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes server-owned limits on mount, environment/permission changes and reconnect, with shared five-minute coalescing
  useEffect(() => {
    if (environmentId !== null && connected && canRefresh && !needsAccess) autoRefresh();
  }, [environmentId, connected, canRefresh, needsAccess]);
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) void settlePromise(() => requestRefresh(true));
  };

  const fiveHourValue = fiveHour
    ? gt`${{ percent: fiveHour.remainingPercent }}% remaining`
    : gt({ context: "usage limit value" })`Unknown`;
  const weeklyValue = weekly
    ? gt`${{ percent: weekly.remainingPercent }}% remaining`
    : gt({ context: "usage limit value" })`Unknown`;
  const description = gt`Outer ring: 5-hour, ${{ session: fiveHourValue }}. Inner ring: weekly, ${{ weekly: weeklyValue }}.`;
  const notice =
    selected === null
      ? gt`Enable Claude in Agents settings to see session limits.`
      : limits.status === "offline-stale"
        ? gt`Environment offline. Limits may be out of date.`
        : (selected.sourceError ??
          (selected.limits ? limitsNotice(selected.limits, messages) : gt`No limits reported.`));
  const setUp = () => {
    if (selected === null || !connected || !canSetUp) return;
    setOpen(false);
    setAccessPrompt({
      environmentId: selected.environmentId,
      environmentLabel: selected.environmentLabel,
      instanceId: selected.instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
    });
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <span id={descriptionId} className="sr-only">
        {description} {limits.status !== "ready" ? notice : null}
      </span>
      <Popover open={open} onOpenChange={onOpenChange}>
        <SharedTooltipTrigger
          disabled={open}
          render={
            <PopoverTrigger
              render={
                <SidebarMenuButton
                  size="icon"
                  aria-label={gt`Claude session limits`}
                  aria-describedby={descriptionId}
                />
              }
            />
          }
          label={
            <span>
              {gt`Claude session limits`}
              <br />
              {description}
              {notice ? (
                <>
                  <br />
                  {notice}
                </>
              ) : null}
            </span>
          }
        >
          <UsageRings fiveHour={fiveHour} weekly={weekly} stale={limits.stale || refreshFailed} />
        </SharedTooltipTrigger>
        <PopoverPopup side="top" align="start" width="md">
          <div className="flex flex-col gap-3">
            <PopoverTitle>{gt`Claude session limits`}</PopoverTitle>
            {limits.options.length > 1 ? (
              <Select value={selected?.key ?? null} onValueChange={setSelectedKey}>
                <SelectTrigger size="sm" aria-label={gt`Account and environment`}>
                  <SelectValue>{selected ? accountOptionLabel(selected) : null}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {limits.options.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      <span className="wrap-anywhere">{accountOptionLabel(option)}</span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : selected ? (
              <p className="text-xs wrap-anywhere">
                {selected.accountLabel}
                <br />
                {selected.email && selected.email !== selected.accountLabel ? (
                  <>
                    {selected.email}
                    <br />
                  </>
                ) : null}
                <span className="text-muted-foreground">{selected.environmentLabel}</span>
              </p>
            ) : null}
            {selected?.plan ? (
              <p className="text-xs text-muted-foreground">{selected.plan}</p>
            ) : null}
            <dl className="flex flex-col gap-3 text-xs">
              {[
                {
                  label: gt`5-hour (outer ring)`,
                  window: fiveHour,
                  value: fiveHourValue,
                  color: "bg-info",
                },
                {
                  label: gt`Weekly (inner ring)`,
                  window: weekly,
                  value: weeklyValue,
                  color: "bg-success",
                },
              ].map(({ label, window, value, color }) => (
                <div
                  key={label}
                  className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1"
                >
                  <dt className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 rounded-full",
                        limits.stale ? "bg-muted-foreground" : color,
                      )}
                    />
                    {label}
                  </dt>
                  <dd className="font-medium tabular-nums">{value}</dd>
                  <dd className="col-span-2 text-muted-foreground">
                    {window?.resetsAt
                      ? gt`Resets ${{ time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, messages) }}`
                      : gt`Reset time unavailable`}
                  </dd>
                </div>
              ))}
            </dl>
            {notice ? (
              <p role="status" className="text-xs text-muted-foreground">
                {notice}
              </p>
            ) : null}
            {limits.stale && limits.status !== "offline-stale" ? (
              <p className="text-xs text-muted-foreground">{gt`These limits may be out of date.`}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {limits.checkedAt
                ? gt`Last checked ${{ time: formatDayAwareTimestamp(limits.checkedAt, timestampFormat, now, undefined, messages) }}`
                : gt`Not checked yet`}
            </p>
            {refreshFailed ? (
              <p
                role="alert"
                className="text-xs text-destructive-foreground"
              >{gt`Could not refresh limits.`}</p>
            ) : null}
            <div className="flex items-center justify-between gap-2">
              <Button
                size="sm"
                variant="outline"
                render={<Link to="/settings/providers" onClick={() => setOpen(false)} />}
              >
                <T>Agents settings</T>
              </Button>
              {needsAccess ? (
                <Button size="sm" disabled={!connected || !canSetUp} onClick={setUp}>
                  {gt({ context: "allow reading an agent's usage limits" })`Set up`}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!selected || !connected || !canRefresh || refreshing}
                  onClick={() => void refresh()}
                >
                  {refreshing ? gt`Refreshing…` : gt`Refresh limits`}
                </Button>
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {accessPrompt !== null ? (
        <UsageAccessDialog
          prompts={[accessPrompt]}
          onOpenChange={(open) => {
            if (!open) setAccessPrompt(null);
          }}
        />
      ) : null}
    </SidebarMenuItem>
  );
}
