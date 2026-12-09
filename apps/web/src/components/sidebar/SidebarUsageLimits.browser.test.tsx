import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUsageLimits } from "./SidebarUsageLimits";
import type { SidebarUsageLimitsPresentation } from "./SidebarUsageLimits.logic";

const mocks = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    presentations: Atom.make<ReadonlyMap<EnvironmentId, SidebarUsageLimitsPresentation>>(new Map()),
    primary: Atom.make<EnvironmentId | null>(null),
    canRefresh: Atom.family((_id: EnvironmentId | null) => Atom.make(true)),
    canManage: Atom.family((_id: EnvironmentId | null) => Atom.make(true)),
    refresh: vi.fn<(input: unknown) => Promise<void>>(),
    save: vi.fn<(input: unknown) => Promise<void>>(),
  };
});

vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsWithProvidersAtom: mocks.presentations },
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => useAtomValue(mocks.primary),
  usePullRequestsSupported: () => false,
  useIssuesSupported: () => false,
}));
vi.mock("../../state/server", async () => {
  const Effect = await import("effect/Effect");
  const Schema = await import("effect/Schema");
  const { Atom } = await import("effect/reactivity");
  class TestCommandError extends Schema.TaggedError<TestCommandError>()("TestCommandError", {
    cause: Schema.Defect(),
  }) {}
  return {
    themeServerEnvironmentThemesAtom: Atom.make([]),
    serverEnvironment: {
      refreshProviders: {
        label: "Refresh limits",
        permissionAtom: mocks.canRefresh,
        run: (_registry: unknown, input: unknown) =>
          Effect.tryPromise({
            try: () => mocks.refresh(input),
            catch: (cause) => new TestCommandError({ cause }),
          }),
      },
      mutateProviderInstance: {
        label: "Save usage access",
        permissionAtom: mocks.canManage,
        run: (_registry: unknown, input: unknown) =>
          Effect.tryPromise({
            try: () => mocks.save(input),
            catch: (cause) => new TestCommandError({ cause }),
          }),
      },
      configValueAtom: Atom.family(() => Atom.make({ settings: { providerInstances: {} } })),
    },
  };
});
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));
vi.mock("./SidebarScheduledTasksPreview", () => ({ SidebarScheduledTasksPreview: () => null }));
vi.mock("./SidebarHostPressureWarning", () => ({ SidebarHostPressureWarning: () => null }));
vi.mock("./SidebarProviderUpdatePill", () => ({ SidebarProviderUpdatePill: () => null }));
vi.mock("./SidebarUpdatePill", () => ({
  SidebarUpdatePill: () => null,
  SidebarUpdateArchitectureWarning: () => null,
}));

const checkedAt = "2026-12-09T12:00:00.000Z";
function provider(usageLimits?: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claude"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Work",
    enabled: true,
    installed: true,
    status: "ready",
    version: null,
    auth: { status: "authenticated", email: "work@example.invalid", label: "Max" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}
function snapshot(session = 20, weekly = 60): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: session,
        resetsAt: "2026-12-09T16:00:00.000Z",
      },
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: weekly,
        resetsAt: "2026-12-14T12:00:00.000Z",
      },
    ],
  };
}
function presentation(
  label: string,
  usageLimits: ServerProviderUsageLimits | undefined = snapshot(),
  phase: SidebarUsageLimitsPresentation["connection"]["phase"] = "connected",
): SidebarUsageLimitsPresentation {
  return {
    entry: { enabled: true, target: { label } },
    connection: { phase },
    serverConfig: { providers: [provider(usageLimits)] },
  };
}
function setup(id: string) {
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.save.mockReset().mockResolvedValue(undefined);
  const registry = AtomRegistry.make();
  const environmentId = EnvironmentId.make(id);
  registry.set(mocks.primary, environmentId);
  registry.set(mocks.presentations, new Map([[environmentId, presentation("Desk")]]));
  return {
    registry,
    environmentId,
    view: (footer = false) => (
      <RegistryContext.Provider value={registry}>
        <SharedTooltipProvider>
          <SidebarProvider>
            {footer ? (
              <SidebarChromeFooter />
            ) : (
              <SidebarMenu>
                <SidebarUsageLimits />
              </SidebarMenu>
            )}
          </SidebarProvider>
        </SharedTooltipProvider>
      </RegistryContext.Provider>
    ),
    [Symbol.dispose]: () => registry.dispose(),
  };
}
const trigger = () => page.getByRole("button", { name: "Claude session limits", exact: true });
const popup = () => page.getByRole("dialog", { name: "Claude session limits", exact: true });

describe("SidebarUsageLimits", () => {
  it("opens from the keyboard, follows live snapshots, and dismisses with Escape", async () => {
    using fixture = setup("limits-live");
    await using _screen = await render(fixture.view());
    await userEvent.tab();
    await expect.element(trigger()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("tooltip")).not.toBeInTheDocument();
    await expect.element(popup().getByText("80% remaining", { exact: true })).toBeVisible();
    await expect.element(popup().getByText("40% remaining", { exact: true })).toBeVisible();
    await expect.element(popup().getByText("5-hour (outer ring)")).toBeVisible();
    await expect.element(popup().getByText("Weekly (inner ring)")).toBeVisible();
    await expect.element(popup().getByText("Desk", { exact: true })).toBeVisible();
    await expect.element(popup().getByText(/Last checked/)).toBeVisible();
    await expect
      .element(
        popup()
          .getByText(/^Resets /)
          .first(),
      )
      .toBeVisible();
    await act(() =>
      fixture.registry.set(
        mocks.presentations,
        new Map([[fixture.environmentId, presentation("Desk", snapshot(75, 95))]]),
      ),
    );
    await expect.element(popup().getByText("25% remaining", { exact: true })).toBeVisible();
    await expect.element(popup().getByText("5% remaining", { exact: true })).toBeVisible();
    await expect
      .element(trigger())
      .toHaveAccessibleDescription(/5-hour, 25% remaining.*weekly, 5% remaining/);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(popup()).not.toBeInTheDocument();
    await expect.element(trigger()).toHaveFocus();
  });

  it("switches accounts across environments and keeps the selected account during pushes", async () => {
    using fixture = setup("limits-primary");
    const remote = EnvironmentId.make("limits-remote");
    fixture.registry.set(
      mocks.presentations,
      new Map([
        [fixture.environmentId, presentation("Desk", snapshot(10, 30))],
        [remote, presentation("Remote", snapshot(75, 95))],
      ]),
    );
    await using _screen = await render(fixture.view());
    await userEvent.click(trigger());
    await userEvent.click(popup().getByRole("combobox", { name: "Account and environment" }));
    await userEvent.click(page.getByRole("option", { name: /Remote/ }));
    await expect.element(popup().getByText("25% remaining", { exact: true })).toBeVisible();
    await expect.element(popup().getByText("5% remaining", { exact: true })).toBeVisible();
    await act(() =>
      fixture.registry.set(
        mocks.presentations,
        new Map([
          [remote, presentation("Remote", snapshot(50, 80))],
          [fixture.environmentId, presentation("Desk", snapshot(0, 0))],
        ]),
      ),
    );
    await expect.element(popup().getByText("50% remaining", { exact: true })).toBeVisible();
    await expect.element(popup().getByText("20% remaining", { exact: true })).toBeVisible();
    await expect
      .element(popup().getByRole("combobox"))
      .toHaveTextContent("Claude Work · work@example.invalid · Remote");
    await userEvent.keyboard("{Escape}");
  });

  it("keeps missing readings unknown and cached offline readings non-refreshable", async () => {
    using fixture = setup("limits-offline");
    fixture.registry.set(
      mocks.presentations,
      new Map([[fixture.environmentId, presentation("Desk", snapshot(), "offline")]]),
    );
    await using _screen = await render(fixture.view());
    await userEvent.click(trigger());
    await expect.element(popup().getByText(/Environment offline/)).toBeVisible();
    await expect.element(popup().getByText("80% remaining", { exact: true })).toBeVisible();
    await expect.element(popup().getByRole("button", { name: "Refresh limits" })).toBeDisabled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(() =>
      fixture.registry.set(
        mocks.presentations,
        new Map([
          [fixture.environmentId, presentation("Desk", { checkedAt, windows: [] }, "offline")],
        ]),
      ),
    );
    await expect.element(popup().getByText("Unknown", { exact: true }).first()).toBeVisible();
    await expect.element(trigger()).toHaveAccessibleDescription(/5-hour, Unknown.*weekly, Unknown/);
    await act(() => fixture.registry.set(mocks.presentations, new Map()));
    await expect
      .element(popup().getByText("Enable Claude in Agents settings to see session limits."))
      .toBeVisible();
    await expect
      .element(popup().getByRole("link", { name: "Agents settings" }))
      .toHaveAttribute("href", "/settings/providers");
    await userEvent.keyboard("{Escape}");
  });

  it("bounds automatic mount/open/reconnect refreshes and supports explicit refresh and failures", async () => {
    using clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(checkedAt));
    using fixture = setup("limits-refresh");
    await using _screen = await render(fixture.view());
    await vi.waitFor(() =>
      expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith({
        environmentId: fixture.environmentId,
        input: { limitsOnly: true },
      }),
    );
    await userEvent.click(trigger());
    await expect.element(popup().getByRole("button", { name: "Refresh limits" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(trigger());
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    let finish!: () => void;
    using _release = { [Symbol.dispose]: () => finish?.() };
    mocks.refresh.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await userEvent.click(popup().getByRole("button", { name: "Refresh limits" }));
    await expect.element(popup().getByRole("button", { name: "Refreshing…" })).toBeDisabled();
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    await act(async () => {
      finish();
    });
    await expect.element(popup().getByRole("button", { name: "Refresh limits" })).toBeEnabled();
    mocks.refresh.mockRejectedValueOnce(new Error("Probe failed"));
    await userEvent.click(popup().getByRole("button", { name: "Refresh limits" }));
    await expect.element(popup().getByRole("alert")).toHaveTextContent("Could not refresh limits.");
    await act(() =>
      fixture.registry.set(
        mocks.presentations,
        new Map([[fixture.environmentId, presentation("Desk", snapshot(), "offline")]]),
      ),
    );
    clock.mockReturnValue(Date.parse("2026-12-09T12:06:00.000Z"));
    await act(() =>
      fixture.registry.set(
        mocks.presentations,
        new Map([
          [
            fixture.environmentId,
            presentation("Desk", { ...snapshot(), checkedAt: "2026-12-09T12:06:00.000Z" }),
          ],
        ]),
      ),
    );
    await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(4));
    await expect.element(popup().getByRole("alert")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    clock.mockReturnValue(Date.parse("2026-12-09T12:12:00.000Z"));
    await userEvent.click(trigger());
    await vi.waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(5));
    await userEvent.keyboard("{Escape}");
  });

  it("joins an in-flight limits refresh from another usage surface", async () => {
    using fixture = setup("limits-coalescing");
    let finish!: () => void;
    using _release = { [Symbol.dispose]: () => finish?.() };
    const external = refreshUsageLimits(
      fixture.environmentId,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await using _screen = await render(fixture.view());
    await userEvent.click(trigger());
    await userEvent.click(popup().getByRole("button", { name: "Refresh limits" }));
    await expect.element(popup().getByRole("button", { name: "Refreshing…" })).toBeDisabled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(async () => {
      finish();
      await external;
    });
    await expect.element(popup().getByRole("button", { name: "Refresh limits" })).toBeEnabled();
    await userEvent.keyboard("{Escape}");
  });

  it("respects permissions and opens existing usage-access consent without granting it implicitly", async () => {
    using fixture = setup("limits-consent");
    fixture.registry.set(mocks.canRefresh(fixture.environmentId), false);
    await using _screen = await render(fixture.view());
    await userEvent.click(trigger());
    await expect.element(popup().getByRole("button", { name: "Refresh limits" })).toBeDisabled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    await act(() => {
      fixture.registry.set(mocks.canManage(fixture.environmentId), false);
      fixture.registry.set(
        mocks.presentations,
        new Map([
          [
            fixture.environmentId,
            presentation("Desk", { checkedAt, windows: [], needsUsageAccess: true }),
          ],
        ]),
      );
    });
    await expect.element(popup().getByRole("button", { name: "Set up" })).toBeDisabled();
    await act(() => fixture.registry.set(mocks.canManage(fixture.environmentId), true));
    await userEvent.click(popup().getByRole("button", { name: "Set up" }));
    await expect.element(page.getByRole("dialog", { name: "Show agent usage?" })).toBeVisible();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
  });

  it("sits immediately beside the unchanged Usage navigation item", async () => {
    using fixture = setup("limits-navigation");
    await using screen = await render(fixture.view(true));
    const usage = screen.getByRole("button", { name: "Usage", exact: true });
    expect(usage.element().closest("li")?.nextElementSibling).toBe(
      trigger().element().closest("li"),
    );
    await userEvent.click(usage);
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/usage"));
  });
});
