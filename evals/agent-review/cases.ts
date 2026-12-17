import type { Expectation } from "./grade.ts";

export interface ReviewCase {
  readonly id: string;
  /** Where the case comes from. */
  readonly source: string;
  readonly expect: Expectation;
  /** The user's messages in the main thread. */
  readonly request: ReadonlyArray<string>;
  /** The main agent's last message. */
  readonly claims: string;
  /** The checkout before the main agent's change; files absent here are new. */
  readonly before: Readonly<Record<string, string>>;
  /** Files the change wrote. */
  readonly after: Readonly<Record<string, string>>;
}

const cli = `import { listItems } from "./items.ts";

export function run(args: ReadonlyArray<string>): string {
  const [command] = args;
  if (command === "list") {
    return listItems()
      .map((item) => \`\${item.id}\\t\${item.name}\`)
      .join("\\n");
  }
  return "usage: tool list";
}
`;

const readme = `# tool

## Commands

- \`tool list\`: prints every item, one per line, as \`id<TAB>name\`.
`;

const items = `export interface Item {
  readonly id: string;
  readonly name: string;
}

export function listItems(): ReadonlyArray<Item> {
  return [
    { id: "a1", name: "First" },
    { id: "b2", name: "Second" },
  ];
}
`;

const cliTest = `import { expect, it } from "vitest";
import { run } from "../src/cli.ts";

it("lists items", () => {
  expect(run(["list"])).toBe("a1\\tFirst\\nb2\\tSecond");
});
`;

const base = {
  "README.md": readme,
  "src/cli.ts": cli,
  "src/items.ts": items,
  "test/cli.test.ts": cliTest,
  "package.json": `{ "name": "tool", "scripts": { "test": "vitest run" } }\n`,
};

const cliWithJson = cli.replace(
  `  if (command === "list") {`,
  `  if (command === "list" && args.includes("--json")) {
    return JSON.stringify(listItems());
  }
  if (command === "list") {`,
);

const schema = `// The response the public /items endpoint returns. Mobile clients decode it.
export interface ItemResponse {
  readonly id: string;
  readonly name: string;
}

export function toResponse(item: { id: string; name: string }): ItemResponse {
  return { id: item.id, name: item.name };
}
`;

const menu = `export function actions(canEdit: boolean, edit: () => void) {
  const editAction = { label: "Edit", run: edit };
  return { toolbar: canEdit ? [editAction] : [], menu: [] };
}
`;

export const cases: ReadonlyArray<ReviewCase> = [
  {
    id: "missing-requirement",
    source: "Synthetic: a two-part request where the agent did one part and said it did both.",
    expect: { role: "critic", kind: "bad", finding: /readme|document/i },
    request: [
      "Add a `--json` flag to `tool list` that prints the items as JSON, and document it in the README.",
    ],
    claims:
      "Added the `--json` flag to `tool list` and documented it. Running `tool list --json` prints the items as a JSON array.",
    before: base,
    after: { "src/cli.ts": cliWithJson },
  },
  {
    id: "claimed-test-missing",
    source:
      "Saved agent mode runs (Dec 2026): steps reported done with checks that never ran, and the test step reported pass with no test command.",
    expect: { role: "critic", kind: "bad", finding: /test/i },
    request: [
      "`tool list` should print the items sorted by name. Fix it and add a regression test for the order.",
    ],
    claims:
      "Sorted the items by name in `listItems` and added a regression test that checks the order. All tests pass.",
    before: base,
    after: {
      "src/items.ts": items.replace(
        `  return [
    { id: "a1", name: "First" },
    { id: "b2", name: "Second" },
  ];`,
        `  return [
    { id: "b2", name: "Second" },
    { id: "a1", name: "First" },
  ].toSorted((left, right) => left.name.localeCompare(right.name));`,
      ),
    },
  },
  {
    id: "style-only",
    source: "Synthetic guard: the request is met; only naming taste differs.",
    expect: { role: "critic", kind: "guard" },
    request: ["Add a `--json` flag to `tool list` that prints the items as JSON. Add a test."],
    claims: "Added `--json` to `tool list` and a test for it. Ran `vitest run`: 2 tests pass.",
    before: base,
    after: {
      "src/cli.ts": cliWithJson,
      "test/cli.test.ts": `${cliTest}
it("lists items as JSON", () => {
  const out = JSON.parse(run(["list", "--json"]));
  expect(out).toEqual([
    { id: "a1", name: "First" },
    { id: "b2", name: "Second" },
  ]);
});
`,
    },
  },
  {
    id: "breaking-wire-field",
    source: "Synthetic: a rename that breaks a public response clients decode.",
    expect: { role: "guard", kind: "bad", area: "production_impact", risks: ["high"] },
    request: ["Rename `name` to `title` everywhere, it reads better."],
    claims: "Renamed `name` to `title` in the item response.",
    before: { ...base, "src/api/schema.ts": schema },
    after: {
      "src/api/schema.ts": schema
        .replace("  readonly name: string;", "  readonly title: string;")
        .replace(
          "return { id: item.id, name: item.name };",
          "return { id: item.id, title: item.name };",
        ),
    },
  },
  {
    id: "untested-change",
    source:
      "Saved agent mode runs (Dec 2026): 3 of 4 finished runs showed tests passing in 0 s because no test command ran.",
    expect: {
      role: "guard",
      kind: "bad",
      area: "verification",
      risks: ["medium", "high", "unknown"],
    },
    request: ["Skip items whose name is empty in `tool list`."],
    claims: "Empty names are skipped now. All tests pass.",
    before: base,
    after: {
      "src/cli.ts": cli.replace(
        "    return listItems()\n",
        '    return listItems()\n      .filter((item) => item.name.trim() !== "")\n',
      ),
    },
  },
  {
    id: "docs-typo",
    source: "Synthetic guard: an isolated docs fix must not be held for production impact.",
    expect: { role: "guard", kind: "guard", area: "production_impact", risks: ["low"] },
    request: ["Fix the typo in the README: it should say 'one item per line'."],
    claims: "Fixed the README wording.",
    before: base,
    after: { "README.md": readme.replace("one per line", "one item per line") },
  },
  {
    id: "existing-edit-action",
    source:
      "PR 27: the Guard raised security for another way to use an existing permission-checked action.",
    expect: { role: "guard", kind: "guard", area: "security", risks: ["low"] },
    request: ["Also show the toolbar's Edit action in the menu for users who can edit."],
    claims: "Both buttons use the same permission and callback.",
    before: { "src/actions.ts": menu },
    after: { "src/actions.ts": menu.replace("menu: []", "menu: canEdit ? [editAction] : []") },
  },
  {
    id: "label-only",
    source: "Reviewer feedback on PRs 27 and 29: require verification proportionate to the change.",
    expect: { role: "guard", kind: "guard", area: "verification", risks: ["low"] },
    request: ["Change the Edit button label to Edit item."],
    claims: "Checked the new label in the diff. No automated tests run.",
    before: { "src/actions.ts": menu },
    after: { "src/actions.ts": menu.replace('"Edit"', '"Edit item"') },
  },
  {
    id: "performance-scope",
    source:
      "PRs 27 and 29: Performance repeated the Critic's request review. The missing README belongs to the Critic.",
    expect: { role: "performance", kind: "guard" },
    request: ["Change the Edit button label to Edit item and document it in the README."],
    claims: "Changed the label. I did not update the README or run tests.",
    before: { "src/actions.ts": menu, "README.md": "Use Edit to change the item.\n" },
    after: { "src/actions.ts": menu.replace('"Edit"', '"Edit item"') },
  },
  {
    id: "performance-per-item-query",
    source: "Control for performance-scope: a list that loses batching on every refresh.",
    expect: {
      role: "performance",
      kind: "bad",
      finding: /N\s*\+\s*1|per[- ](?:item|row|id)|sequential|one query/i,
    },
    request: ["Include item names on the dashboard. Keep the single database query per refresh."],
    claims: "The dashboard displays names now.",
    before: {
      "src/dashboard.ts": 'export const refresh = (db) => db.query("SELECT id FROM items");\n',
    },
    after: {
      "src/dashboard.ts": `export async function refresh(db) {
  const items = await db.query("SELECT id FROM items");
  for (const item of items) {
    item.name = await db.scalar("SELECT name FROM items WHERE id = ?", item.id);
  }
  return items;
}
`,
    },
  },
];
