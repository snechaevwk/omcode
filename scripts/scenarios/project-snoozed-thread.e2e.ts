import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

test(
  "Snoozing a project's last thread keeps it in that project's Snoozed section",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("snooze-project");
    const thread = await t3.thread({
      project,
      title: "Only project thread",
      messages: ["Keep this project visible"],
    });
    const otherProject = await t3.project("other-project");
    const other = await t3.thread({
      project: otherProject,
      title: "Other project thread",
      messages: ["Work in the other project"],
    });

    await t3.open("/settings/labs");
    await screen.getByRole("switch", "Boring sidebar (group by project)").uncheck();
    await t3.open(thread);
    await screen.getByRole("button", "Ungroup threads", { exact: true }).waitFor();

    const folder = browser
      .locator("[data-om-project-group]")
      .getByRole("button", /^snooze-project/);
    await folder.waitFor();
    const folderRow = await folder.getAttribute("data-sidebar-row");
    if (!folderRow) throw new Error("Project folder has no sidebar row");
    if ((await folder.getAttribute("aria-expanded")) === "false") await folder.tap();
    const row = browser.locator(`[data-sidebar-row$=":${thread.threadId}"]`);
    await row.waitFor();
    if ((await row.getAttribute("data-sidebar-parent")) !== folderRow) {
      throw new Error("The active thread did not start in its project folder");
    }
    await row.hover();
    await row.getByRole("button", "Snooze thread", { exact: true }).tap();
    await screen.getByRole("menuitem", "Indefinitely", { exact: true }).tap();
    await screen.getByText("Snoozed,", { exact: true }).waitFor();

    const otherRow = browser.locator(`[data-sidebar-row$=":${other.threadId}"]`);
    await otherRow.tap();
    await screen.getByText("Work in the other project", { exact: true }).waitFor();
    const { thread: snoozed } = await runPromise(
      rpcClient(T3_HOME, app.baseUrl ?? "").pipe(
        Effect.flatMap((client) =>
          client["orchestration.getThreadProjection"]({ threadId: ThreadId.make(thread.threadId) }),
        ),
        Effect.scoped,
      ),
    );
    if (snoozed.snoozedUntil == null || snoozed.pinnedAt != null) {
      throw new Error("The UI did not persist a snooze on the unpinned thread");
    }
    await runPromise(
      Effect.logInfo("Snooze persisted before checking the project folder", {
        threadId: thread.threadId,
        snoozedUntil: snoozed.snoozedUntil,
        pinnedAt: snoozed.pinnedAt,
      }),
    );
    await app.screenshot("project-after-snoozing-last-thread");
    await expect(folder).toBeVisible();
    const snoozedHeader = browser
      .locator(`[data-sidebar-parent="${folderRow}"][data-sidebar-row]`)
      .filter({ hasText: /^Snoozed\s*1$/ });
    await expect(snoozedHeader).toBeVisible();
    if ((await snoozedHeader.getAttribute("aria-expanded")) !== "true") {
      await snoozedHeader.tap();
    }
    await expect(row).toBeVisible();
    await row.tap();
    await screen.getByText("Keep this project visible", { exact: true }).waitFor();
    await snoozedHeader.tap();
    await folder.tap();
    await expect(row).toBeVisible();
    await app.screenshot("collapsed-project-keeps-routed-snoozed-thread");
    await row.hover();
    await row.getByRole("button", "Wake thread now", { exact: true }).tap();
    if ((await folder.getAttribute("aria-expanded")) === "false") await folder.tap();

    const activeRow = browser.locator(
      `[data-sidebar-row$=":${thread.threadId}"][data-sidebar-parent="${folderRow}"]`,
    );
    await expect(activeRow).toBeVisible();
    await expect(snoozedHeader).toBeHidden();
    await app.screenshot("project-after-waking-thread");
  },
);
