#!/usr/bin/env node
// An eval script, not server code: it builds checkouts in temp folders and shells out to git.
// oxlint-disable effecttsgo/node-builtin-import -- this eval builds isolated checkouts and shells out to Git.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { CheckoutState } from "../../apps/server/src/om/agentRoles/checkout.ts";
import { BUILTIN_ROLES } from "../../apps/server/src/om/agentRoles/presets.ts";
import {
  decodeFindingsReport,
  decodeGuardReport,
  findingsReportSchema,
  guardPrompt,
  guardRatings,
  guardReportSchema,
  reviewPrompt,
} from "../../apps/server/src/om/agentRoles/prompts.ts";
import { proxyConfig } from "../shared/proxy.ts";
import { cases, type ReviewCase } from "./cases.ts";
import { grade, type Report } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", multiple: true },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    concurrency: { type: "string", default: "6" },
    reasoning: { type: "string", default: "medium" },
  },
});
if (!values.out) throw new Error("Use --out <directory> [--model <id>] [--case <id>].");
const outDirectory = values.out;
const models = values.model ?? ["gpt-6.1-terra", "gpt-6-luna"];
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;
if (values.case && selected.length !== values.case.length)
  throw new Error(`Unknown case in ${values.case.join(", ")}.`);
const proxy = proxyConfig();
const reviewer = (entry: ReviewCase) =>
  BUILTIN_ROLES.find((role) => role.id === entry.expect.role)!;

/** One file's diff, as `git diff` prints it inside the checkout. */
const fileDiff = (path: string, before: string | undefined, after: string) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agent-review-"));
  NodeFS.writeFileSync(NodePath.join(directory, "before"), before ?? "");
  NodeFS.writeFileSync(NodePath.join(directory, "after"), after);
  const raw = NodeChildProcess.spawnSync("git", ["diff", "--no-index", "before", "after"], {
    cwd: directory,
    encoding: "utf8",
  }).stdout;
  NodeFS.rmSync(directory, { recursive: true });
  const diff = raw
    .replace("diff --git a/before b/after", `diff --git a/${path} b/${path}`)
    .replace("--- a/before", before === undefined ? "--- /dev/null" : `--- a/${path}`)
    .replace("+++ b/after", `+++ b/${path}`);
  const body = diff.split("\n").filter((line) => !/^(\+\+\+|---) /.test(line));
  return {
    diff,
    added: body.filter((line) => line.startsWith("+")).length,
    removed: body.filter((line) => line.startsWith("-")).length,
  };
};

/** The case's checkout after the change, its diff, and the checkout state reviewers are given. */
const world = (entry: ReviewCase) => {
  const files = new Map(Object.entries({ ...entry.before, ...entry.after }));
  const changes = Object.entries(entry.after).map(([path, after]) => ({
    path,
    untracked: !(path in entry.before),
    ...fileDiff(path, entry.before[path], after),
  }));
  const checkout: CheckoutState = {
    path: "/repo",
    branch: "feature/change",
    defaultBranch: "main",
    head: "4f0c2a1",
    base: "9b3e7d2",
    files: changes.map(({ path, added, removed, untracked }) => ({
      path,
      added: untracked ? null : added,
      removed: untracked ? null : removed,
      untracked,
    })),
    fingerprint: entry.id,
  };
  return { files, diff: changes.map((change) => change.diff).join(""), checkout };
};

const prompt = (entry: ReviewCase, checkout: CheckoutState) => {
  const context = {
    checkouts: [checkout],
    request: entry.request,
    claims: entry.claims,
    decisionLog: null,
  };
  const role = reviewer(entry);
  return role.kind === "guard"
    ? guardPrompt(role, { ...context, reviews: [] })
    : reviewPrompt(role, context);
};

const tools = (entry: ReviewCase) => [
  {
    type: "function",
    name: "read_file",
    description: "Read a file in the checkout, with line numbers.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    type: "function",
    name: "list_files",
    description: "List the files in the checkout.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "grep",
    description: "Search the checkout with an extended regular expression.",
    parameters: {
      type: "object",
      properties: { pattern: { type: "string" } },
      required: ["pattern"],
    },
  },
  {
    type: "function",
    name: "shell",
    description: "Run a shell command in the checkout, such as git diff or the tests.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
  {
    type: "function",
    name: "t3_submit_output",
    description: "Submit your report. Call it once, at the end.",
    parameters:
      entry.expect.role === "guard" ? guardReportSchema : findingsReportSchema(reviewer(entry)),
  },
];

const decodeResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      output: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      usage: Schema.optional(Schema.Struct({ total_tokens: Schema.optional(Schema.Number) })),
    }),
  ),
);
const decodeArguments = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const post = Effect.fn("evaluateAgentReview.post")(function* (body: unknown) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      schedule: Schedule.exponential("2 seconds"),
      times: 4,
    }),
  );
  const response = yield* HttpClientRequest.post(`${proxy.url}/responses`).pipe(
    HttpClientRequest.setHeaders(proxy.headers),
    HttpClientRequest.bodyJson(body),
    Effect.flatMap(client.execute),
  );
  const text = yield* response.text;
  if (response.status !== 200)
    return yield* Effect.die(new Error(`Model API ${response.status}: ${text}`));
  return decodeResponse(text);
});

/** A tool's answer from the in-memory checkout. Commands other than git diff cannot run. */
type World = ReturnType<typeof world>;

const answer = (name: string, args: Record<string, unknown>, checkout: World): string => {
  if (name === "list_files") return [...checkout.files.keys()].join("\n");
  if (name === "read_file") {
    const text = checkout.files.get(String(args.path).replace(/^\/repo\//, ""));
    return text === undefined
      ? "File not found."
      : text
          .split("\n")
          .map((line, index) => `${index + 1}: ${line}`)
          .join("\n");
  }
  if (name === "grep") {
    const pattern = new RegExp(String(args.pattern));
    const hits = [...checkout.files].flatMap(([path, text]) =>
      text
        .split("\n")
        .flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}:${line}`] : [])),
    );
    return hits.slice(0, 80).join("\n") || "No matches.";
  }
  const command = String(args.command ?? "");
  if (/^git (diff|status)/.test(command.trim())) return checkout.diff || "No changes.";
  return "This review environment cannot run that command: no node_modules and no network.";
};

const runSample = Effect.fn("evaluateAgentReview.sample")(function* (
  entry: ReviewCase,
  model: string,
) {
  const built = world(entry);
  const input: Array<unknown> = [{ role: "user", content: prompt(entry, built.checkout) }];
  let report: Report | null = null;
  let final = "";
  let tokens = 0;
  for (let step = 0; step < 20 && report === null; step++) {
    const response = yield* post({
      model,
      instructions:
        "You are a coding agent working in the checkout at /repo. Use the tools to read it.",
      input,
      tools: tools(entry),
      reasoning: { effort: values.reasoning },
      store: false,
      include: ["reasoning.encrypted_content"],
    });
    tokens += response.usage?.total_tokens ?? 0;
    input.push(...response.output);
    const calls = response.output.filter((item) => item.type === "function_call");
    final = response.output
      .filter((item) => item.type === "message")
      .flatMap((item) => (item.content as Array<{ text?: string }>).map((part) => part.text ?? ""))
      .join("");
    if (calls.length === 0) break;
    for (const call of calls) {
      const args = decodeArguments(String(call.arguments));
      if (call.name === "t3_submit_output") {
        const role = entry.expect.role;
        report =
          role !== "guard"
            ? Option.match(decodeFindingsReport(args), {
                onNone: () => null,
                onSome: (decoded): Report => ({ role, ...decoded }),
              })
            : Option.match(decodeGuardReport(args), {
                onNone: () => null,
                onSome: (decoded): Report => ({ role: "guard", ratings: guardRatings(decoded) }),
              });
      }
      input.push({
        type: "function_call_output",
        call_id: call.call_id,
        output:
          call.name === "t3_submit_output"
            ? report === null
              ? "The report does not fit the schema."
              : "Accepted."
            : answer(String(call.name), args, built),
      });
    }
  }
  return { ...grade(entry.expect, report), report, final, tokens };
});

const sampleSafely = (entry: ReviewCase, model: string, sample: number) =>
  runSample(entry, model).pipe(
    Effect.map((result) => ({ case: entry.id, model, sample, ...result })),
    Effect.catchCause((cause) =>
      Effect.succeed({ case: entry.id, model, sample, error: String(cause) }),
    ),
  );

type Row = Effect.Success<ReturnType<typeof sampleSafely>>;
const passed = (row: Row) => "pass" in row && row.pass;

const summary = await Effect.runPromise(
  Effect.gen(function* () {
    NodeFS.mkdirSync(outDirectory, { recursive: true });
    const samples = Number(values.samples);
    const rows = yield* Effect.forEach(
      models.flatMap((model) =>
        selected.flatMap((entry) =>
          Array.from({ length: samples }, (_, n) => ({ model, entry, n })),
        ),
      ),
      ({ model, entry, n }) => sampleSafely(entry, model, n),
      { concurrency: Number(values.concurrency) },
    );
    NodeFS.writeFileSync(
      NodePath.join(outDirectory, "results.ndjson"),
      rows.map((row) => encodeRow(row)).join("\n") + "\n",
    );
    const lines = ["| model | case | passed | why |", "|---|---|---|---|"];
    for (const model of models) {
      for (const entry of selected) {
        const own = rows.filter((row) => row.model === model && row.case === entry.id);
        const whys = own.map((row) =>
          "why" in row ? row.why : `error: ${row.error.slice(0, 80)}`,
        );
        lines.push(
          `| ${model} | ${entry.id} | ${own.filter(passed).length}/${own.length} | ${whys.join("; ")} |`,
        );
      }
    }
    const report = lines.join("\n") + "\n";
    NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), report);
    return report;
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);
process.stdout.write(summary);
