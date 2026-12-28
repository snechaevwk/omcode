import type { EnvironmentPresentationWithProviders } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import {
  collectProviderUsageLimits,
  instanceHubs,
  remainingPercent,
} from "@t3tools/shared/usageLimits";

type EnvironmentConnectionPhase = EnvironmentPresentationWithProviders["connection"]["phase"];

export interface SidebarUsageLimitsPresentation {
  readonly entry: { readonly enabled: boolean; readonly target: { readonly label: string } };
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> | null;
}

export interface SidebarUsageLimitOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly instanceLabel: string;
  readonly accountLabel: string;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly connectionPhase: EnvironmentConnectionPhase;
  readonly limits: ServerProviderUsageLimits | undefined;
  readonly sourceError: string | null;
}

function overallWindow(
  limits: ServerProviderUsageLimits | undefined,
  id: "five_hour" | "seven_day",
  kind: "session" | "weekly",
) {
  const window = limits?.windows.find(
    (window) =>
      window.id === id &&
      window.kind === kind &&
      !window.modelIds?.length &&
      !window.providerIds?.length &&
      Number.isFinite(window.usedPercent),
  );
  return window ? { ...window, remainingPercent: remainingPercent(window) } : null;
}

export type SidebarUsageLimitsStatus =
  | "absent"
  | "access-required"
  | "unavailable"
  | "offline-stale"
  | "ready";

export function resolveSidebarUsageLimits(input: {
  readonly presentations: ReadonlyMap<EnvironmentId, SidebarUsageLimitsPresentation>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly selectedKey: string | null;
  readonly now: number;
}) {
  const options: SidebarUsageLimitOption[] = [];
  for (const [environmentId, presentation] of input.presentations) {
    if (!presentation.entry.enabled) continue;
    const config = presentation.serverConfig;
    for (const provider of config?.providers ?? []) {
      if (!provider.enabled || provider.driver !== "claudeAgent") continue;
      const hubs = instanceHubs(provider, config?.usageLimitSources ?? []);
      // Isolating the instance prevents a sibling login or an unrelated hub replacing its snapshot.
      const report = collectProviderUsageLimits(provider.instanceId, [provider], hubs, input.now);
      const accounts = report?.accounts.filter((account) => account.driver === "claudeAgent") ?? [];
      const base = {
        environmentId,
        environmentLabel: presentation.entry.target.label,
        instanceId: provider.instanceId,
        instanceLabel: provider.displayName?.trim() || provider.instanceId,
        connectionPhase: presentation.connection.phase,
      };
      if (accounts.length === 0) {
        options.push({
          ...base,
          key: JSON.stringify([environmentId, provider.instanceId, "instance"]),
          accountLabel: base.instanceLabel,
          email: provider.auth.email,
          plan: provider.auth.label,
          limits: provider.usageLimits,
          sourceError: hubs.find((source) => source.error)?.error ?? null,
        });
      }
      for (const account of accounts) {
        const native = account.instanceId === provider.instanceId;
        const source = native
          ? undefined
          : hubs.find((source) =>
              source.accounts.some((entry) => `${source.id}:${entry.id}` === account.id),
            );
        options.push({
          ...base,
          key: JSON.stringify([
            environmentId,
            provider.instanceId,
            ...(native ? ["instance"] : ["source", account.id]),
          ]),
          accountLabel: account.displayName ?? account.email ?? account.label,
          email: account.email,
          plan: account.plan,
          limits: account.limits,
          sourceError: source?.error ?? null,
        });
      }
    }
  }
  options.sort(
    (left, right) =>
      Number(right.environmentId === input.primaryEnvironmentId) -
        Number(left.environmentId === input.primaryEnvironmentId) ||
      left.key.localeCompare(right.key),
  );
  const selected = options.find((option) => option.key === input.selectedKey) ?? options[0] ?? null;
  const limits = selected?.limits;
  const offline = selected !== null && selected.connectionPhase !== "connected";
  const hidden = limits?.needsUsageAccess || limits?.unavailable?.reason === "unsupported";
  const fiveHour = hidden ? null : overallWindow(limits, "five_hour", "session");
  const weekly = hidden ? null : overallWindow(limits, "seven_day", "weekly");
  const status: SidebarUsageLimitsStatus = limits?.needsUsageAccess
    ? "access-required"
    : limits?.unavailable || selected?.sourceError
      ? "unavailable"
      : offline
        ? "offline-stale"
        : fiveHour || weekly
          ? "ready"
          : "absent";
  return {
    options,
    selected,
    status,
    stale: offline || limits?.unavailable?.reason === "probeFailed" || !!selected?.sourceError,
    checkedAt: limits?.checkedAt ?? null,
    fiveHour,
    weekly,
  };
}
