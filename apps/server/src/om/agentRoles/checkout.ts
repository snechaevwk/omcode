// What reviewers look at in a thread's checkout, read with git: where its changes start, a
// fingerprint that moves whenever they do, and the facts the Guard rates them on.
import * as Effect from "effect/Effect";

import type * as ProcessRunner from "../../processRunner.ts";

export interface ChangedFile {
  readonly path: string;
  /** Null for binary files. */
  readonly added: number | null;
  readonly removed: number | null;
  readonly untracked: boolean;
}

export interface CheckoutState {
  readonly path: string;
  readonly branch: string | null;
  readonly defaultBranch: string | null;
  readonly head: string;
  /** The commit the changes start from: where the branch left the default branch, or HEAD. */
  readonly base: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly fingerprint: string;
}

const MAX_HASHED_UNTRACKED = 500;

/** A short hash for telling texts apart; not for security. */
export const textHash = (text: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
};

type Runner = ProcessRunner.ProcessRunner["Service"];

const gitIn = (processes: Runner, cwd: string) => (args: ReadonlyArray<string>) =>
  processes
    .run({
      command: "git",
      args,
      cwd,
      timeout: "60 seconds",
      timeoutBehavior: "timedOutResult",
      outputMode: "truncate",
    })
    .pipe(
      Effect.map((result) => (result.code === 0 && !result.timedOut ? result.stdout : null)),
      Effect.orElseSucceed(() => null),
    );

const lines = (text: string | null): ReadonlyArray<string> =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The checkout's state, or null when `path` is not a git checkout. */
export const readCheckout = Effect.fn("AgentRoles.readCheckout")(function* (
  processes: Runner,
  path: string,
) {
  const git = gitIn(processes, path);
  const head = (yield* git(["rev-parse", "HEAD"]))?.trim();
  if (!head) return null;
  const branch = (yield* git(["branch", "--show-current"]))?.trim() || null;
  const remoteDefault = (yield* git([
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]))?.trim();
  let defaultRef: string | null = remoteDefault || null;
  if (defaultRef === null) {
    for (const candidate of ["origin/main", "origin/master", "main", "master"]) {
      if ((yield* git(["rev-parse", "--verify", "--quiet", candidate])) !== null) {
        defaultRef = candidate;
        break;
      }
    }
  }
  const defaultBranch = defaultRef?.replace(/^origin\//, "") ?? null;
  const onDefault = branch === null || branch === defaultBranch;
  const base =
    onDefault || defaultRef === null
      ? head
      : ((yield* git(["merge-base", "HEAD", defaultRef]))?.trim() ?? head);

  const tracked = lines(yield* git(["diff", "--numstat", base])).flatMap((line) => {
    const [added, removed, ...rest] = line.split("\t");
    const file = rest.join("\t");
    return file === ""
      ? []
      : [
          {
            path: file,
            added: added === "-" ? null : Number(added),
            removed: removed === "-" ? null : Number(removed),
            untracked: false,
          },
        ];
  });
  const untrackedPaths = lines(yield* git(["ls-files", "--others", "--exclude-standard"]));
  const untrackedHashes =
    untrackedPaths.length === 0
      ? ""
      : ((yield* git(["hash-object", "--", ...untrackedPaths.slice(0, MAX_HASHED_UNTRACKED)])) ??
        "");
  const uncommitted = (yield* git(["diff", "HEAD", "--no-color"])) ?? "";
  const fingerprint = textHash(
    `${head}\n${uncommitted}\n${untrackedPaths.join("\n")}\n${untrackedHashes}`,
  );
  const state: CheckoutState = {
    path,
    branch,
    defaultBranch,
    head,
    base,
    files: [
      ...tracked,
      ...untrackedPaths.map((file) => ({
        path: file,
        added: null,
        removed: null,
        untracked: true,
      })),
    ],
    fingerprint,
  };
  return state;
});

/** Where an autonomous run logs its decisions, relative to the checkout. */
export const decisionLogPath = (branch: string | null): string | null =>
  branch === null ? null : `docs/decisions/${branch.replaceAll("/", "-")}.md`;

const AREAS = {
  interfaces:
    /(^|\/)(contracts?|schemas?|proto|openapi|swagger|graphql|api)(\/|\.|$)|\.(proto|graphql)$/i,
  migrations: /migrat/i,
  security: /(auth|permission|secur|crypto|secret|token|session|oauth|password|credential)/i,
  dependencies:
    /(^|\/)(package\.json|[^/]*lock[^/]*|requirements[^/]*\.txt|pyproject\.toml|go\.(mod|sum)|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?)$/i,
  docs: /\.(md|mdx|rst|adoc)$|(^|\/)docs?\//i,
  tests: /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$/i,
} as const;

export type ChangeArea = keyof typeof AREAS;

/** The changed files that touch each area the Guard looks at. */
export const changeAreas = (
  files: ReadonlyArray<ChangedFile>,
): Record<ChangeArea, ReadonlyArray<string>> => {
  const touching = (pattern: RegExp) =>
    files.filter((file) => pattern.test(file.path)).map((file) => file.path);
  return {
    interfaces: touching(AREAS.interfaces),
    migrations: touching(AREAS.migrations),
    security: touching(AREAS.security),
    dependencies: touching(AREAS.dependencies),
    docs: touching(AREAS.docs),
    tests: touching(AREAS.tests),
  };
};
