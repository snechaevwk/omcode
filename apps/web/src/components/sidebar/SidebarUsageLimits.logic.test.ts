import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveSidebarUsageLimits,
  type SidebarUsageLimitsPresentation,
} from "./SidebarUsageLimits.logic";

const primary = EnvironmentId.make("primary");
const remote = EnvironmentId.make("remote");
const checkedAt = "2026-12-09T12:00:00.000Z";
const now = Date.parse(checkedAt);
const fiveHourReset = "2026-12-09T16:00:00.000Z";
const weeklyReset = "2026-12-14T12:00:00.000Z";

function limits(session = 20, weekly = 60): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: session,
        resetsAt: fiveHourReset,
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: weekly,
        resetsAt: weeklyReset,
      },
    ],
  };
}

function provider(id: string, overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated", email: `${id}@example.invalid`, label: "Max" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limits(),
    ...overrides,
  };
}

function environment(
  providers: readonly ServerProvider[],
  overrides: Partial<SidebarUsageLimitsPresentation> = {},
): SidebarUsageLimitsPresentation {
  return {
    entry: { enabled: true, target: { label: "Desk" } },
    connection: { phase: "connected" },
    serverConfig: { providers },
    ...overrides,
  };
}

function resolve(
  presentations: ReadonlyMap<EnvironmentId, SidebarUsageLimitsPresentation>,
  selectedKey: string | null = null,
  primaryEnvironmentId: EnvironmentId | null = primary,
) {
  return resolveSidebarUsageLimits({ presentations, primaryEnvironmentId, selectedKey, now });
}

function hub(
  id: string,
  accounts: UsageLimitSourceSnapshot["accounts"],
  overrides: Partial<UsageLimitSourceSnapshot> = {},
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(id),
    kind: "cliproxy",
    label: id,
    origin: "http://127.0.0.1:8317",
    checkedAt,
    accounts,
    ...overrides,
  };
}

describe("resolveSidebarUsageLimits", () => {
  it("prefers enabled Claude on the primary environment and uses a stable fallback", () => {
    const presentations = new Map([
      [remote, environment([provider("remote")])],
      [
        primary,
        environment([
          provider("zulu"),
          provider("disabled", { enabled: false }),
          provider("codex", { driver: ProviderDriverKind.make("codex") }),
          provider("alpha", { usageLimits: undefined }),
        ]),
      ],
      [
        EnvironmentId.make("disabled"),
        environment([provider("hidden")], {
          entry: { enabled: false, target: { label: "Disabled" } },
        }),
      ],
    ]);
    const result = resolve(presentations);
    expect(result.options.map((option) => [option.environmentId, option.instanceId])).toEqual([
      [primary, "alpha"],
      [primary, "zulu"],
      [remote, "remote"],
    ]);
    expect(result.selected?.instanceId).toBe("alpha");
    expect(result.status).toBe("absent");
    const reversed = new Map([...presentations].reverse());
    expect(resolve(reversed).selected?.key).toBe(result.selected?.key);
    const fallback = resolve(presentations, null, null).selected;
    expect(resolve(reversed, null, null).selected?.key).toBe(fallback?.key);
    presentations.set(primary, environment([], { serverConfig: null }));
    expect(resolve(presentations).selected?.environmentId).toBe(remote);
  });

  it("retains a valid selection through updates, renames, and newly available primary accounts", () => {
    const presentations = new Map([[remote, environment([provider("work")])]]);
    const key = resolve(presentations).selected!.key;
    presentations.set(primary, environment([provider("personal")]));
    const failed = { ...limits(80, 90), unavailable: { reason: "probeFailed" as const } };
    presentations.set(
      remote,
      environment([provider("work", { displayName: "Renamed", usageLimits: failed })], {
        connection: { phase: "reconnecting" },
      }),
    );
    const updated = resolve(presentations, key);
    expect(updated.selected).toMatchObject({ key, instanceLabel: "Renamed", limits: failed });
    expect(updated.status).toBe("unavailable");
    expect(updated.stale).toBe(true);
    presentations.set(remote, environment([provider("work", { usageLimits: undefined })]));
    const absent = resolve(presentations, key);
    expect(absent.selected?.key).toBe(key);
    expect([absent.status, absent.fiveHour, absent.weekly]).toEqual(["absent", null, null]);
    presentations.set(remote, environment([provider("work", { enabled: false })]));
    expect(resolve(presentations, key).selected?.environmentId).toBe(primary);
  });

  it("scopes equal instance ids by environment and never borrows a missing ring from another account", () => {
    const presentations = new Map([
      [primary, environment([provider("claude", { usageLimits: limits(10, 30) })])],
      [remote, environment([provider("claude", { usageLimits: limits(75, 95) })])],
    ]);
    const initial = resolve(presentations);
    expect(new Set(initial.options.map((option) => option.key)).size).toBe(2);
    const remoteKey = initial.options.find((option) => option.environmentId === remote)!.key;
    const selected = resolve(presentations, remoteKey);
    expect([selected.fiveHour?.remainingPercent, selected.weekly?.remainingPercent]).toEqual([
      25, 5,
    ]);
    presentations.set(
      remote,
      environment([
        provider("claude", { usageLimits: { checkedAt, windows: [limits(75).windows[0]!] } }),
      ]),
    );
    const sparse = resolve(presentations, remoteKey);
    expect(sparse.selected?.key).toBe(remoteKey);
    expect(sparse.fiveHour?.remainingPercent).toBe(25);
    expect(sparse.weekly).toBeNull();
  });

  it("keeps sibling instance snapshots separate even when they share an email", () => {
    const auth = { status: "authenticated" as const, email: "same@example.invalid" };
    const presentations = new Map([
      [
        primary,
        environment([
          provider("first", { auth, usageLimits: limits(10, 20) }),
          provider("second", { auth, usageLimits: limits(70, 80) }),
        ]),
      ],
    ]);
    const options = resolve(presentations).options;
    expect(options).toHaveLength(2);
    const second = resolve(presentations, options[1]!.key);
    expect([second.fiveHour?.remainingPercent, second.weekly?.remainingPercent]).toEqual([30, 20]);
  });

  it("offers routed hub accounts individually, ignores unrelated sources, and retains the chosen account", () => {
    const routed = hub("routed", [
      { id: "b.json", driver: ProviderDriverKind.make("claudeAgent"), usageLimits: limits(80, 10) },
      { id: "a.json", driver: ProviderDriverKind.make("claudeAgent"), usageLimits: limits(10, 80) },
      { id: "codex.json", driver: ProviderDriverKind.make("codex"), usageLimits: limits(0, 0) },
    ]);
    const own = provider("proxy", {
      auth: { status: "authenticated", endpoint: routed.origin },
      usageLimits: { checkedAt, windows: [], unavailable: { reason: "unsupported" } },
    });
    const unrelated = hub(
      "elsewhere",
      [
        {
          id: "other.json",
          driver: ProviderDriverKind.make("claudeAgent"),
          usageLimits: limits(0, 0),
        },
      ],
      { origin: "https://elsewhere.invalid" },
    );
    const presentations = new Map([
      [
        primary,
        environment([own], {
          serverConfig: { providers: [own], usageLimitSources: [unrelated, routed] },
        }),
      ],
    ]);
    const initial = resolve(presentations);
    expect(initial.options.map((option) => option.accountLabel)).toEqual([
      "routed · a",
      "routed · b",
    ]);
    const selected = resolve(presentations, initial.options[1]!.key);
    expect([selected.fiveHour?.remainingPercent, selected.weekly?.remainingPercent]).toEqual([
      20, 90,
    ]);
    presentations.set(
      primary,
      environment([own], {
        serverConfig: {
          providers: [own],
          usageLimitSources: [
            { ...routed, accounts: [...routed.accounts].reverse(), error: "Hub is offline" },
          ],
        },
      }),
    );
    const updated = resolve(presentations, selected.selected!.key);
    expect(updated.selected?.key).toBe(selected.selected!.key);
    expect(updated.selected?.sourceError).toBe("Hub is offline");
    expect(updated.status).toBe("unavailable");
    expect(updated.stale).toBe(true);
    expect(updated.fiveHour?.remainingPercent).toBe(20);
  });

  it("selects only overall five-hour and seven-day windows, not scoped weekly or monthly spend", () => {
    const scoped: ServerProviderUsageWindow[] = [
      { id: "seven_day_opus", kind: "weekly", label: "Weekly · Opus", usedPercent: 100 },
      { id: "monthly_spend", kind: "monthly", label: "Monthly spend", usedPercent: 100 },
      { id: "seven_day", kind: "weekly", label: "Scoped", usedPercent: 100, modelIds: ["opus"] },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Provider",
        usedPercent: 100,
        providerIds: ["anthropic"],
      },
      { id: "five_hour", kind: "other", label: "Not a session", usedPercent: 100 },
    ];
    const presentations = new Map([
      [primary, environment([provider("claude", { usageLimits: { checkedAt, windows: scoped } })])],
    ]);
    const absent = resolve(presentations);
    expect([absent.status, absent.fiveHour, absent.weekly]).toEqual(["absent", null, null]);
    presentations.set(
      primary,
      environment([
        provider("claude", {
          usageLimits: { checkedAt, windows: [...scoped, ...limits().windows] },
        }),
      ]),
    );
    const overall = resolve(presentations);
    expect(overall.fiveHour).toMatchObject({
      id: "five_hour",
      remainingPercent: 80,
      resetsAt: fiveHourReset,
    });
    expect(overall.weekly).toMatchObject({
      id: "seven_day",
      remainingPercent: 40,
      resetsAt: weeklyReset,
    });
  });

  it.each([
    { windows: [], status: "absent", session: null, weekly: null },
    { windows: [limits().windows[0]!], status: "ready", session: 80, weekly: null },
    { windows: [limits().windows[1]!], status: "ready", session: null, weekly: 40 },
  ])("keeps sparse windows unknown: $session / $weekly", ({ windows, status, session, weekly }) => {
    const result = resolve(
      new Map([
        [primary, environment([provider("claude", { usageLimits: { checkedAt, windows } })])],
      ]),
    );
    expect(result.status).toBe(status);
    expect(result.fiveHour?.remainingPercent ?? null).toBe(session);
    expect(result.weekly?.remainingPercent ?? null).toBe(weekly);
  });

  it.each([
    { snapshot: undefined, status: "absent", stale: false, remaining: null },
    {
      snapshot: { ...limits(), needsUsageAccess: true as const },
      status: "access-required",
      stale: false,
      remaining: null,
    },
    {
      snapshot: { ...limits(), unavailable: { reason: "unsupported" as const } },
      status: "unavailable",
      stale: false,
      remaining: null,
    },
    {
      snapshot: { ...limits(), unavailable: { reason: "probeFailed" as const } },
      status: "unavailable",
      stale: true,
      remaining: 80,
    },
    {
      snapshot: { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } },
      status: "unavailable",
      stale: true,
      remaining: null,
    },
  ])(
    "represents $status without inventing unused quota",
    ({ snapshot, status, stale, remaining }) => {
      const result = resolve(
        new Map([[primary, environment([provider("claude", { usageLimits: snapshot })])]]),
      );
      expect(result.status).toBe(status);
      expect(result.stale).toBe(stale);
      expect(result.fiveHour?.remainingPercent ?? null).toBe(remaining);
      if (remaining === null) expect(result.weekly).toBeNull();
      expect(result.checkedAt).toBe(snapshot?.checkedAt ?? null);
    },
  );

  it.each(["available", "offline", "connecting", "reconnecting", "error", "unsupported"] as const)(
    "marks cached limits as offline-stale while the environment is %s",
    (phase) => {
      const result = resolve(
        new Map([[primary, environment([provider("claude")], { connection: { phase } })]]),
      );
      expect(result.status).toBe("offline-stale");
      expect(result.stale).toBe(true);
      expect([result.fiveHour?.remainingPercent, result.weekly?.remainingPercent]).toEqual([
        80, 40,
      ]);
      expect(result.checkedAt).toBe(checkedAt);
    },
  );

  it("has no quota when no Claude account is configured or its snapshot is absent offline", () => {
    const absent = resolve(new Map());
    expect([absent.status, absent.selected, absent.fiveHour, absent.weekly]).toEqual([
      "absent",
      null,
      null,
      null,
    ]);
    const offline = resolve(
      new Map([
        [
          primary,
          environment([provider("claude", { usageLimits: undefined })], {
            connection: { phase: "offline" },
          }),
        ],
      ]),
    );
    expect([offline.status, offline.fiveHour, offline.weekly]).toEqual([
      "offline-stale",
      null,
      null,
    ]);
  });

  it.each([0, 100])("uses reported %s-percent boundaries without predicting a reset", (used) => {
    const snapshot = limits(used, used);
    const result = resolve(
      new Map([
        [
          primary,
          environment([
            provider("claude", {
              usageLimits: {
                ...snapshot,
                windows: snapshot.windows.map((window) => ({
                  ...window,
                  resetsAt: "2026-12-08T12:00:00.000Z",
                })),
              },
            }),
          ]),
        ],
      ]),
    );
    expect([result.fiveHour?.remainingPercent, result.weekly?.remainingPercent]).toEqual([
      100 - used,
      100 - used,
    ]);
  });
});
