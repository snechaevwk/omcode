// OM Code fork: agent roles. After a turn of a thread's main agent changes files, its reviewers
// check the changes in threads of their own, blocking findings go back to the main agent, and the
// work is published. A thread's record is saved after every move, and turn command ids derive
// from the thread and a counter, so a restart waits for the turns it had started.
import {
  AgentRole,
  AgentRolesDocument,
  AgentRolesError,
  type AgentRolesActiveThread,
  type AgentRolesControlInput,
  type AgentRolesSetThreadSetupInput,
  type AgentRolesUsage,
  agentRoleMainThreadId,
  agentRoleThreadId,
  CommandId,
  type GuardRating,
  guardVerdict,
  isThreadReviewBusy,
  MessageId,
  OM_AGENT_ROLE_ORIGIN,
  OM_THREAD_SETUP_CONTEXT_KIND,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2UserInputQuestion,
  ProjectId,
  type ReviewEntry,
  type RunId,
  type RuntimeRequestId,
  ThreadId,
  type ThreadReviewState,
  type ThreadSetup,
} from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { decisionLogPath, readCheckout, textHash } from "./checkout.ts";
import {
  afterRound,
  applyResponses,
  changedCheckouts,
  checkoutsFingerprint,
  checkoutsToPublish,
  endCycle,
  entryId,
  isCycleActive,
  publishMode,
  pullRequestsWait,
  queueCheckout,
  type ReviewedCheckout,
  settleCheckouts,
  setupReviewers,
  startCycle,
  ThreadRecord,
} from "./cycle.ts";
import { defaultDocument } from "./presets.ts";
import {
  decodeFindingsReport,
  decodeGuardReport,
  decodeResponses,
  findingsMessage,
  findingsReportSchema,
  guardPrompt,
  guardRatings,
  guardReportSchema,
  leadInstructions,
  pullRequestNotes,
  recheckPrompt,
  reportAgainPrompt,
  responsesSchema,
  type ReviewContext,
  reviewPrompt,
  summaryPrompt,
} from "./prompts.ts";
import { sumUsage } from "./usage.ts";

const DOCUMENT_FILE = "om-agent-roles.json";
const THREADS_DIRECTORY = "om-agent-role-threads";
// A turn can run for hours; each wait is bounded so a missed end is looked for again.
const WAIT_SLICE_MS = 10 * 60 * 1000;
/** Starts every command and message id the server sends, so its own turns are told apart. */
const ID_PREFIX = `${OM_AGENT_ROLE_ORIGIN}:`;
const SETUP_CHIP = new RegExp(`${OM_THREAD_SETUP_CONTEXT_KIND}/setup-([a-f0-9]+)`, "g");
const LIVE_RUN = new Set(["preparing", "queued", "starting", "running"]);
const AUTO_ANSWER =
  "Nobody can answer right now. Decide yourself: choose what the code and the request support best, note the decision in the decision log if the thread keeps one, and carry on.";

const fail = (message: string) => new AgentRolesError({ message });
const because =
  (what: string) =>
  (cause: unknown): AgentRolesError =>
    fail(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`);

// Roles of a kind this version does not know, such as the removed implementer, are dropped rather
// than failing the whole file and losing the user's reviewers.
const decodeStoredDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literal(1), roles: Schema.Array(Schema.Unknown) }),
  ),
);
const decodeRole = Schema.decodeUnknownOption(AgentRole);
const decodeDocument = (text: string) =>
  decodeStoredDocument(text).pipe(
    Effect.map((stored): AgentRolesDocument => ({
      version: 1,
      roles: stored.roles.flatMap((role) => Option.toArray(decodeRole(role))),
    })),
  );
const encodeDocument = Schema.encodeEffect(Schema.fromJsonString(AgentRolesDocument));
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadRecord));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(ThreadRecord));

const instructionsKey = (instructions: string) => textHash(instructions).slice(0, 12);

/** The user's words without composer chips: the setup chip goes, others keep their label. */
const plainUserText = (text: string) =>
  replaceComposerContextReferences(text, (reference) =>
    reference.kind === OM_THREAD_SETUP_CONTEXT_KIND ? "" : `[${reference.label}]`,
  ).trim();

/** An answer for a question nobody is there to answer. */
const autoAnswer = (question: OrchestrationV2UserInputQuestion): unknown => {
  const first = question.options[0];
  if (first === undefined || question.allowCustomAnswer !== false) return AUTO_ANSWER;
  const value = first.value ?? first.label;
  if (!question.multiSelect) return value;
  return question.options
    .slice(0, Math.max(1, question.minSelections ?? 1))
    .map((option) => option.value ?? option.label);
};

export class AgentRoles extends Context.Service<
  AgentRoles,
  {
    readonly document: Stream.Stream<AgentRolesDocument>;
    readonly saveRole: (role: AgentRole) => Effect.Effect<void, AgentRolesError>;
    readonly deleteRole: (id: string) => Effect.Effect<void, AgentRolesError>;
    readonly resetBuiltins: Effect.Effect<void, AgentRolesError>;
    /** Sets how a thread runs, before its first message or at any time after. */
    readonly setThreadSetup: (
      input: AgentRolesSetThreadSetupInput,
    ) => Effect.Effect<
      { readonly instructions: string; readonly instructionsKey: string },
      AgentRolesError
    >;
    readonly thread: (threadId: string) => Stream.Stream<ThreadReviewState | null>;
    /** Threads whose reviewers or publishing are going, for the sidebar. */
    readonly active: Stream.Stream<ReadonlyArray<AgentRolesActiveThread>>;
    readonly control: (input: AgentRolesControlInput) => Effect.Effect<void, AgentRolesError>;
    /**
     * Whether a pull request the thread's main agent asks for waits for the thread's next cycle,
     * and whether reviewers check it first. Null when it opens right away.
     */
    readonly pullRequestsWait: (
      threadId: string,
    ) => Effect.Effect<{ readonly reviewers: boolean } | null>;
    /** Has the next cycle review `path` with the thread's own checkout and open its pull request. */
    readonly queueCheckout: (input: {
      readonly threadId: string;
      readonly path: string;
      readonly projectId: string;
    }) => Effect.Effect<void, AgentRolesError>;
    /** Tokens and estimated cost of the thread and each reviewer thread. */
    readonly usage: (threadId: string) => Effect.Effect<AgentRolesUsage, AgentRolesError>;
  }
>()("t3/om/agentRoles/AgentRoles") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const processes = yield* ProcessRunner.ProcessRunner;
  const git = yield* GitManager.GitManager;
  const taskFolders = yield* TaskFolders.TaskFolders;
  const pullRequestWatch = yield* PullRequestWatchService.PullRequestWatchService;
  const environmentId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const atomic = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const documentPath = path.join(config.stateDir, DOCUMENT_FILE);
  const stored = yield* fs.readFileString(documentPath).pipe(
    Effect.flatMap(decodeDocument),
    Effect.tapError((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.void
        : Effect.logWarning("Reviewers file could not be read; using built-ins until saved", {
            error: String(error),
          }),
    ),
    Effect.option,
  );
  const documentRef = yield* SubscriptionRef.make<AgentRolesDocument>(
    Option.getOrElse(stored, defaultDocument),
  );
  const documentWrites = yield* Semaphore.make(1);

  const upsert = <A extends { readonly id: string }>(list: ReadonlyArray<A>, item: A) =>
    list.some((entry) => entry.id === item.id)
      ? list.map((entry) => (entry.id === item.id ? item : entry))
      : [...list, item];

  const threadsDirectory = path.join(config.stateDir, THREADS_DIRECTORY);
  const threadFile = (threadId: string) =>
    path.join(threadsDirectory, `${encodeURIComponent(threadId)}.json`);
  yield* fs.makeDirectory(threadsDirectory, { recursive: true }).pipe(Effect.ignore);
  const loaded = yield* fs.readDirectory(threadsDirectory).pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
    Effect.flatMap((names) =>
      Effect.forEach(
        names.filter((name) => name.endsWith(".json")),
        (name) =>
          fs
            .readFileString(path.join(threadsDirectory, name))
            .pipe(Effect.flatMap(decodeRecord), Effect.option),
      ),
    ),
  );
  const records = yield* SubscriptionRef.make<ReadonlyMap<string, ThreadRecord>>(
    new Map(
      loaded.flatMap((record) =>
        Option.isSome(record) ? [[record.value.state.threadId, record.value]] : [],
      ),
    ),
  );
  const saving = yield* Semaphore.make(1);
  const loops = yield* FiberMap.make<string>();

  const getRecord = (threadId: string) =>
    SubscriptionRef.get(records).pipe(
      Effect.flatMap((all) => {
        const record = all.get(threadId);
        return record === undefined
          ? Effect.fail(fail("This thread has no reviewers or setup."))
          : Effect.succeed(record);
      }),
    );

  const write = Effect.fn("AgentRoles.write")(function* (record: ThreadRecord) {
    const next: ThreadRecord = {
      ...record,
      state: { ...record.state, updatedAt: yield* now },
    };
    const text = yield* encodeRecord(next).pipe(
      Effect.mapError(because("Could not encode the thread's review")),
    );
    yield* atomic(
      writeFileStringAtomically({ filePath: threadFile(next.state.threadId), contents: text }),
    ).pipe(Effect.mapError(because("Could not save the thread's review")));
    yield* SubscriptionRef.update(records, (all) => new Map(all).set(next.state.threadId, next));
    return next;
  });

  /** Changes a thread's record from its latest saved form; reviewers save it side by side. */
  const update = (
    threadId: string,
    change: (record: ThreadRecord) => ThreadRecord | Effect.Effect<ThreadRecord, AgentRolesError>,
  ) =>
    saving.withPermits(1)(
      Effect.gen(function* () {
        const changed = change(yield* getRecord(threadId));
        return yield* write(Effect.isEffect(changed) ? yield* changed : changed);
      }),
    );

  const setupInstructions = (setup: ThreadSetup, roles: ReadonlyArray<AgentRole>) => {
    const instructions = leadInstructions({
      setup,
      reviewers: setup.reviewers.flatMap((id) => {
        const role = roles.find((candidate) => candidate.id === id);
        return role === undefined ? [] : [role];
      }),
    });
    return { instructions, instructionsKey: instructionsKey(instructions) };
  };

  const changeDocument = (
    change: (current: AgentRolesDocument) => Effect.Effect<AgentRolesDocument, AgentRolesError>,
  ) =>
    documentWrites.withPermits(1)(
      Effect.gen(function* () {
        const next = yield* change(yield* SubscriptionRef.get(documentRef));
        const text = yield* encodeDocument(next).pipe(
          Effect.mapError(because("Could not encode reviewers")),
        );
        yield* atomic(
          writeFileStringAtomically({ filePath: documentPath, contents: `${text}\n` }),
        ).pipe(Effect.mapError(because("Could not save reviewers")));
        yield* SubscriptionRef.set(documentRef, next);
        // A reviewer's name is part of what main agents are told.
        for (const record of (yield* SubscriptionRef.get(records)).values()) {
          const fresh = setupInstructions(record.state.setup, next.roles);
          if (fresh.instructionsKey === record.state.instructionsKey) continue;
          yield* update(record.state.threadId, (current) => ({
            ...current,
            state: { ...current.state, ...fresh },
          }));
        }
      }),
    );

  const saveRole = Effect.fn("AgentRoles.saveRole")(function* (role: AgentRole) {
    if (role.name.trim() === "") return yield* fail("The reviewer needs a name.");
    yield* changeDocument((current) => {
      const existing = current.roles.find((candidate) => candidate.id === role.id);
      if (existing !== undefined && existing.kind !== role.kind)
        return Effect.fail(fail("A reviewer's kind cannot change."));
      if (existing === undefined && role.kind !== "reviewer")
        return Effect.fail(fail("New reviewers have the reviewer kind."));
      return Effect.succeed({ ...current, roles: upsert(current.roles, role) });
    });
  });

  const deleteRole = Effect.fn("AgentRoles.deleteRole")(function* (id: string) {
    yield* changeDocument((current) => {
      const role = current.roles.find((candidate) => candidate.id === id);
      return role !== undefined && role.kind !== "reviewer"
        ? Effect.fail(fail(`${role.name} is built in. Restore built-ins resets it instead.`))
        : Effect.succeed({ ...current, roles: current.roles.filter((r) => r.id !== id) });
    });
  });

  const resetBuiltins = changeDocument((current) =>
    Effect.succeed({
      ...current,
      roles: defaultDocument().roles.reduce((roles, role) => upsert(roles, role), current.roles),
    }),
  );

  const setThreadSetup = Effect.fn("AgentRoles.setThreadSetup")(function* (
    input: AgentRolesSetThreadSetupInput,
  ) {
    const roles = (yield* SubscriptionRef.get(documentRef)).roles;
    const setup: ThreadSetup = {
      ...input.setup,
      reviewers: input.setup.reviewers.filter((id) => roles.some((role) => role.id === id)),
    };
    const fresh = setupInstructions(setup, roles);
    const existing = (yield* SubscriptionRef.get(records)).get(input.threadId);
    if (existing !== undefined) {
      yield* update(input.threadId, (current) => ({
        ...current,
        state: { ...current.state, setup, ...fresh },
      }));
      return fresh;
    }
    yield* saving.withPermits(1)(
      Effect.gen(function* () {
        const at = yield* now;
        yield* write({
          state: {
            threadId: input.threadId,
            projectId: input.projectId,
            setup,
            ...fresh,
            deliveredKey: null,
            status: "idle",
            detail: null,
            cycle: 0,
            reviews: [],
            roleThreads: {},
            pullRequest: null,
            startedAt: null,
            updatedAt: at,
          },
          cycle: null,
          reviewedFingerprint: null,
          checkouts: [],
          seq: 0,
          turns: {},
        });
      }),
    );
    return fresh;
  });

  /**
   * The checkouts a cycle covers, the thread's own first: the one it runs in, the other
   * repositories of its task folder, and those the main agent asked a pull request for.
   */
  const checkoutsOf = Effect.fn("AgentRoles.checkoutsOf")(function* (record: ThreadRecord) {
    const shell = yield* threads
      .getThreadShell(ThreadId.make(record.state.threadId))
      .pipe(Effect.orElseSucceed(() => null));
    const worktreePath = shell?.worktreePath ?? null;
    const own =
      worktreePath ??
      (yield* projects.getById(ProjectId.make(record.state.projectId)).pipe(
        Effect.map((project) => Option.getOrNull(project)?.workspaceRoot ?? null),
        Effect.orElseSucceed(() => null),
      ));
    const taskFolder =
      worktreePath === null
        ? null
        : yield* taskFolders.find(worktreePath).pipe(Effect.orElseSucceed(() => null));
    const key = normalizeProjectPathForComparison;
    const queued = new Set(record.checkouts.map((checkout) => key(checkout.path)));
    const seen = new Set<string>();
    // The thread's own checkouts are never settled: they are reviewed whenever they change.
    const candidates = [
      ...(own === null ? [] : [{ path: own, projectId: record.state.projectId, published: null }]),
      ...(taskFolder?.repositories.map((repository) => ({
        path: repository.worktreePath,
        projectId: taskFolder.projectId,
        published: null,
      })) ?? []),
      ...record.checkouts,
    ].filter((candidate) => {
      const at = key(candidate.path);
      if (seen.has(at)) return false;
      seen.add(at);
      return true;
    });
    const read = yield* Effect.forEach(
      candidates,
      (candidate) =>
        readCheckout(processes, candidate.path).pipe(
          Effect.map((state): ReadonlyArray<ReviewedCheckout> =>
            state === null
              ? []
              : [
                  {
                    state,
                    projectId: candidate.projectId,
                    own: own !== null && key(candidate.path) === key(own),
                    queued: queued.has(key(candidate.path)),
                    published: candidate.published,
                  },
                ],
          ),
        ),
      { concurrency: 4 },
    );
    return read.flat();
  });

  const fingerprintOf = (record: ThreadRecord) =>
    checkoutsOf(record).pipe(
      Effect.map((checkouts) => {
        const changed = changedCheckouts(checkouts);
        return changed.length === 0 ? null : checkoutsFingerprint(changed);
      }),
    );

  const reviewContext = Effect.fn("AgentRoles.reviewContext")(function* (
    record: ThreadRecord,
    checkouts: ReadonlyArray<ReviewedCheckout>,
  ) {
    const found = yield* threads
      .getThreadRecords(ThreadId.make(record.state.threadId), ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    const messages = found?.messages ?? [];
    const own = (checkouts.find((checkout) => checkout.own) ?? checkouts[0]!).state;
    const changed = changedCheckouts(checkouts).map((checkout) => checkout.state);
    const log = decisionLogPath(own.branch);
    const logExists =
      log !== null &&
      (yield* fs.exists(path.join(own.path, log)).pipe(Effect.orElseSucceed(() => false)));
    const context: ReviewContext = {
      checkouts: changed.length === 0 ? [own] : changed,
      request: messages
        .filter((message) => message.role === "user" && message.createdBy === "user")
        .map((message) => plainUserText(message.text))
        .filter((text) => text !== ""),
      claims: messages.findLast((message) => message.role === "assistant")?.text ?? "",
      // Relative to the thread's own checkout, so named in full once others are reviewed too.
      decisionLog:
        log !== null && (logExists || record.state.setup.autonomous)
          ? changed.length > 1
            ? path.join(own.path, log)
            : log
          : null,
    };
    return context;
  });

  const roleThreadLink = (record: ThreadRecord, entry: ReviewEntry) => {
    const threadId = entry.threadId ?? record.state.roleThreads[entry.roleId];
    return threadId === undefined
      ? null
      : formatThreadLink({ environmentId, threadId: ThreadId.make(threadId) }, entry.roleName);
  };

  /** Waits for a turn to end and returns how it ended. */
  const waitFor = Effect.fn("AgentRoles.waitFor")(function* (
    projectId: string,
    threadId: string,
    turnId: string,
  ) {
    while (true) {
      const waited = yield* threads
        .waitForThread({
          projectId: ProjectId.make(projectId),
          threadId: ThreadId.make(threadId),
          runId: turnId as RunId,
          timeoutMs: WAIT_SLICE_MS,
        })
        .pipe(Effect.mapError(because("Could not wait for the turn")));
      if (!waited.timedOut && waited.run !== null) return waited.run;
    }
  });

  /** Sends a turn to the role's reviewer thread, starting the thread on its first turn. */
  const sendToRole = Effect.fn("AgentRoles.sendToRole")(function* (
    record: ThreadRecord,
    role: AgentRole,
    text: string,
    outputSchema: Readonly<Record<string, Schema.Json>>,
  ) {
    const state = record.state;
    const id = `${ID_PREFIX}${state.threadId}:${record.seq}`;
    const known = state.roleThreads[role.id];
    if (known !== undefined) {
      const sent = yield* threads
        .sendToThread({
          projectId: ProjectId.make(state.projectId),
          commandId: CommandId.make(id),
          threadId: ThreadId.make(known),
          messageId: MessageId.make(id),
          text,
          attachments: [],
          mode: "queue",
          outputSchema,
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(because(`Could not send to the ${role.name}`)));
      return { threadId: known, turnId: sent.run.id as string };
    }
    const main = yield* threads
      .getThreadShell(ThreadId.make(state.threadId))
      .pipe(Effect.mapError(because("Could not read the thread")));
    if (main === null) return yield* fail("The thread no longer exists.");
    const threadId = agentRoleThreadId(state.threadId, role.id);
    const launched = yield* launches
      .launch({
        commandId: CommandId.make(id),
        threadId: ThreadId.make(threadId),
        projectId: ProjectId.make(state.projectId),
        title: `${role.name} · ${main.title}`,
        titleRenamed: true,
        modelSelection: role.model ?? main.modelSelection,
        runtimeMode: main.runtimeMode,
        interactionMode: "default",
        workspaceStrategy:
          main.worktreePath === null
            ? { type: "root" }
            : {
                type: "existing_worktree",
                worktreePath: main.worktreePath,
                ...(main.branch === null ? {} : { branch: main.branch }),
              },
        initialMessage: { messageId: MessageId.make(id), text, attachments: [], outputSchema },
        createdBy: "system",
        creationSource: "server",
        workflowRun: {
          environmentId,
          runId: state.threadId,
          workflow: OM_AGENT_ROLE_ORIGIN,
          step: role.name,
        },
      })
      .pipe(Effect.mapError(because(`Could not start the ${role.name}'s thread`)));
    const turn = launched.projection.runs.find((candidate) => candidate.userMessageId === id);
    if (turn === undefined) return yield* fail(`The ${role.name}'s thread started without a turn.`);
    return { threadId: launched.threadId as string, turnId: turn.id as string };
  });

  /** Sends a turn to the main agent. */
  const sendToMain = Effect.fn("AgentRoles.sendToMain")(function* (
    record: ThreadRecord,
    text: string,
    outputSchema: Readonly<Record<string, Schema.Json>> | undefined,
    notice: { readonly summary: string; readonly outcome: "updated" | "completed" },
  ) {
    const id = `${ID_PREFIX}${record.state.threadId}:${record.seq}`;
    const threadId = ThreadId.make(record.state.threadId);
    return yield* threads
      .sendToThread({
        projectId: ProjectId.make(record.state.projectId),
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(id),
        text,
        attachments: [],
        mode: "queue",
        ...(outputSchema === undefined ? {} : { outputSchema }),
        // The orchestrator takes notifications only as queued, agent-created messages.
        notification: { source: { kind: "system" }, ...notice },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.map((sent) => sent.run.id as string),
        // A notification's turn item is not a user message, which the send's own check expects.
        Effect.catchTags({
          ThreadManagementDurableRunProjectionError: () =>
            threads.getThreadRecords(threadId, ["messages"]).pipe(
              Effect.flatMap(({ messages }) => {
                const runId = messages.find((message) => message.id === id)?.runId;
                return runId == null
                  ? Effect.fail(fail("The main agent's turn for the review did not start."))
                  : Effect.succeed(runId as string);
              }),
            ),
        }),
        Effect.mapError(because("Could not send the review to the main agent")),
      );
  });

  /**
   * Runs one reviewer turn to its report, resuming a turn already under way. A turn that ends
   * without an accepted report is asked for it once more.
   */
  const runReviewer = Effect.fn("AgentRoles.runReviewer")(function* <A>(
    threadId: string,
    role: AgentRole,
    id: string,
    prompt: string,
    outputSchema: Readonly<Record<string, Schema.Json>>,
    decode: (value: unknown) => Option.Option<A>,
  ) {
    let record = yield* getRecord(threadId);
    if (record.turns[id] === undefined) {
      record = yield* update(threadId, (current) => ({ ...current, seq: current.seq + 1 }));
      const sent = yield* sendToRole(record, role, prompt, outputSchema);
      record = yield* update(threadId, (current) => ({
        ...current,
        turns: { ...current.turns, [id]: { ...sent, attempt: 0 } },
        state: {
          ...current.state,
          roleThreads: { ...current.state.roleThreads, [role.id]: sent.threadId },
          reviews: current.state.reviews.map((entry) =>
            entry.id === id ? { ...entry, threadId: sent.threadId } : entry,
          ),
        },
      }));
    }
    while (true) {
      const turn = record.turns[id]!;
      const ended = yield* waitFor(record.state.projectId, turn.threadId, turn.turnId);
      if (ended.status !== "completed")
        return {
          report: Option.none<A>(),
          problem: `The ${role.name}'s turn ended as ${ended.status}.`,
        };
      const report = ended.output === undefined ? Option.none<A>() : decode(ended.output.value);
      if (Option.isSome(report)) return { report, problem: null };
      if (turn.attempt >= 1) return { report, problem: `The ${role.name} ended without a report.` };
      record = yield* update(threadId, (current) => ({ ...current, seq: current.seq + 1 }));
      const again = yield* sendToRole(record, role, reportAgainPrompt, outputSchema);
      record = yield* update(threadId, (current) => ({
        ...current,
        turns: { ...current.turns, [id]: { ...again, attempt: 1 } },
      }));
    }
  });

  const newEntry = (role: AgentRole, cycle: number, round: number, at: string): ReviewEntry => ({
    id: entryId(cycle, round, role.id),
    roleId: role.id,
    roleName: role.name,
    roleKind: role.kind,
    cycle,
    round,
    threadId: null,
    status: "running",
    verdict: null,
    summary: "",
    findings: [],
    requirements: [],
    ratings: [],
    responses: [],
    startedAt: at,
    endedAt: null,
  });

  const addEntries = (threadId: string, entries: ReadonlyArray<ReviewEntry>) =>
    update(threadId, (current) => ({
      ...current,
      state: {
        ...current.state,
        reviews: [
          ...current.state.reviews,
          ...entries.filter((entry) => !current.state.reviews.some((e) => e.id === entry.id)),
        ],
      },
    }));

  const finishEntry = Effect.fn("AgentRoles.finishEntry")(function* (
    threadId: string,
    id: string,
    change: Partial<ReviewEntry>,
  ) {
    const at = yield* now;
    return yield* update(threadId, (current) => {
      const { [id]: _done, ...turns } = current.turns;
      return {
        ...current,
        turns,
        state: {
          ...current.state,
          reviews: current.state.reviews.map((entry) =>
            entry.id === id ? { ...entry, status: "done", endedAt: at, ...change } : entry,
          ),
        },
      };
    });
  });

  const roles = () => SubscriptionRef.get(documentRef).pipe(Effect.map((doc) => doc.roles));

  const requireCheckouts = Effect.fn("AgentRoles.requireCheckouts")(function* (
    record: ThreadRecord,
  ) {
    const checkouts = yield* checkoutsOf(record);
    return checkouts.length === 0
      ? yield* fail("The thread's checkout is not a git repository.")
      : checkouts;
  });

  const findingsRound = Effect.fn("AgentRoles.findingsRound")(function* (threadId: string) {
    const record = yield* getRecord(threadId);
    const cycle = record.cycle!;
    const { findings, guard } = setupReviewers(record, yield* roles());
    const roundRoles = cycle.roundRoles.flatMap((id) => {
      const role = findings.find((candidate) => candidate.id === id);
      return role === undefined ? [] : [role];
    });
    const context = yield* reviewContext(record, yield* requireCheckouts(record));
    const at = yield* now;
    yield* addEntries(
      threadId,
      roundRoles.map((role) => newEntry(role, cycle.number, cycle.round, at)),
    );
    yield* Effect.forEach(
      roundRoles,
      (role) => {
        const id = entryId(cycle.number, cycle.round, role.id);
        const earlier = record.state.reviews.find(
          (entry) => entry.id === entryId(cycle.number, cycle.round - 1, role.id),
        );
        const prompt =
          cycle.round === 1 || earlier === undefined
            ? reviewPrompt(role, context)
            : recheckPrompt(context, earlier.responses);
        return runReviewer(
          threadId,
          role,
          id,
          prompt,
          findingsReportSchema(role),
          decodeFindingsReport,
        ).pipe(
          Effect.flatMap(({ report, problem }) =>
            Option.isNone(report)
              ? finishEntry(threadId, id, { status: "failed", summary: problem ?? "" })
              : finishEntry(threadId, id, {
                  verdict: report.value.verdict,
                  summary: report.value.summary,
                  requirements: report.value.requirements ?? [],
                  findings: report.value.findings.map((finding) => ({
                    ...finding,
                    location: finding.location ?? null,
                  })),
                }),
          ),
        );
      },
      { concurrency: "unbounded", discard: true },
    );
    const next = afterRound(yield* getRecord(threadId), guard);
    if (next.phase !== "responding") {
      yield* update(threadId, (current) => ({
        ...current,
        cycle: { ...current.cycle!, phase: next.phase },
        state: {
          ...current.state,
          status: next.phase === "guard" ? "reviewing" : "publishing",
        },
      }));
      return;
    }
    const counted = yield* update(threadId, (current) => ({
      ...current,
      seq: current.seq + 1,
      state: {
        ...current.state,
        status: "fixing",
        detail: null,
      },
    }));
    const blockingCount = next.blocking.reduce(
      (sum, entry) => sum + entry.findings.filter((finding) => finding.blocking).length,
      0,
    );
    const turnId = yield* sendToMain(
      counted,
      findingsMessage({
        entries: next.blocking.map((entry) => ({ entry, link: roleThreadLink(counted, entry) })),
        autonomous: counted.state.setup.autonomous,
      }),
      responsesSchema,
      {
        summary: `${next.blocking.map((entry) => entry.roleName).join(" and ")} found ${blockingCount} blocking ${blockingCount === 1 ? "problem" : "problems"}`,
        outcome: "updated",
      },
    );
    yield* update(threadId, (current) => ({
      ...current,
      cycle: { ...current.cycle!, phase: "responding", leadTurnId: turnId },
    }));
  });

  const awaitResponses = Effect.fn("AgentRoles.awaitResponses")(function* (threadId: string) {
    const record = yield* getRecord(threadId);
    const turnId = record.cycle?.leadTurnId;
    if (turnId == null) {
      yield* update(threadId, (current) => applyResponses(current, []));
      return;
    }
    const ended = yield* waitFor(record.state.projectId, threadId, turnId);
    if (ended.status !== "completed") {
      const at = yield* now;
      yield* update(threadId, (current) =>
        endCycle(current, `Review stopped: the main agent's turn ${ended.status}.`, at),
      );
      return;
    }
    const responses = Option.match(
      ended.output === undefined ? Option.none() : decodeResponses(ended.output.value),
      { onNone: () => [], onSome: (decoded) => decoded.responses },
    );
    yield* update(threadId, (current) => {
      const next = applyResponses(current, responses);
      return { ...next, state: { ...next.state, detail: null } };
    });
  });

  const guardStep = Effect.fn("AgentRoles.guardStep")(function* (threadId: string) {
    const record = yield* getRecord(threadId);
    const cycle = record.cycle!;
    const { guard } = setupReviewers(record, yield* roles());
    if (guard !== undefined) {
      const context = yield* reviewContext(record, yield* requireCheckouts(record));
      const entry = newEntry(guard, cycle.number, cycle.round, yield* now);
      yield* addEntries(threadId, [entry]);
      const { report, problem } = yield* runReviewer(
        threadId,
        guard,
        entry.id,
        guardPrompt(guard, {
          ...context,
          reviews: record.state.reviews.filter((candidate) => candidate.cycle === cycle.number),
        }),
        guardReportSchema,
        decodeGuardReport,
      );
      if (Option.isNone(report)) {
        yield* finishEntry(threadId, entry.id, { status: "failed", summary: problem ?? "" });
      } else {
        const ratings: ReadonlyArray<GuardRating> = guardRatings(report.value);
        yield* finishEntry(threadId, entry.id, {
          verdict: guardVerdict(ratings),
          summary: report.value.summary,
          ratings,
        });
      }
    }
    yield* update(threadId, (current) => ({
      ...current,
      cycle: { ...current.cycle!, phase: "outcome" },
      state: { ...current.state, status: "publishing" },
    }));
  });

  const sendSummary = Effect.fn("AgentRoles.sendSummary")(function* (
    threadId: string,
    reviews: ReadonlyArray<ReviewEntry>,
  ) {
    const counted = yield* update(threadId, (current) => ({ ...current, seq: current.seq + 1 }));
    const links = [...new Set(reviews.map((entry) => entry.roleId))].flatMap((roleId) => {
      const entry = reviews.findLast((candidate) => candidate.roleId === roleId)!;
      const link = roleThreadLink(counted, entry);
      return link === null ? [] : [link];
    });
    yield* sendToMain(
      counted,
      summaryPrompt({ reviews, links, autonomous: counted.state.setup.autonomous }),
      undefined,
      { summary: "Reviewers are done: summary requested", outcome: "completed" },
    );
  });

  /** Commits, pushes and opens one checkout's pull request, and watches one it opened. */
  const publishCheckout = Effect.fn("AgentRoles.publishCheckout")(function* (input: {
    readonly record: ThreadRecord;
    readonly checkout: ReviewedCheckout;
    readonly actionId: string;
    readonly draft: boolean;
    readonly reviews: ReadonlyArray<ReviewEntry>;
  }) {
    const { record, checkout } = input;
    const { state } = checkout;
    const threadId = ThreadId.make(record.state.threadId);
    const published = yield* git
      .runStackedAction(
        {
          actionId: input.actionId,
          cwd: state.path,
          action: "commit_push_pr",
          featureBranch: state.branch === null || state.branch === state.defaultBranch,
          threadId,
          projectId: ProjectId.make(checkout.projectId),
        },
        {
          asUser: true,
          pullRequest: {
            draft: input.draft,
            notes: pullRequestNotes({
              reviews: input.reviews,
              decisionLog:
                checkout.own && record.state.setup.autonomous
                  ? decisionLogPath(state.branch)
                  : null,
            }),
          },
        },
      )
      .pipe(
        Effect.map((result) => ({
          url: result.pr.url ?? null,
          opened: result.pr.status === "created",
          problem: null,
        })),
        Effect.catch((error) =>
          Effect.succeed({ url: null, opened: false, problem: error.message as string | null }),
        ),
      );
    // Only a pull request this action opened is watched, so a watch the user stopped stays off.
    if (published.opened && published.url !== null) {
      yield* pullRequestWatch
        .setWatching({ threadId, target: { url: published.url }, watching: true, until: "merged" })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not watch the pull request", {
              threadId,
              error: error.message,
            }),
          ),
        );
    }
    const after = yield* readCheckout(processes, state.path);
    // The commit and push can succeed while the pull request does not, such as on a remote
    // with no forge; the user then has the branch to open one from.
    const pushed = after !== null && after.head !== state.head;
    const detail =
      published.problem === null
        ? published.url === null
          ? "Pushed; no pull request opened."
          : null
        : pushed
          ? `Pushed \`${after.branch ?? after.head.slice(0, 12)}\`. Pull request failed: ${published.problem}`
          : `Could not publish: ${published.problem}`;
    return {
      name: path.basename(state.path),
      path: state.path,
      own: checkout.own,
      url: published.url,
      detail,
      failed: published.problem !== null && !pushed,
      // What a queued checkout is settled at, so it is not published again until it changes.
      settledAt: checkout.queued && !checkout.own ? (after?.fingerprint ?? null) : null,
    };
  });

  const outcome = Effect.fn("AgentRoles.outcome")(function* (threadId: string) {
    const record = yield* getRecord(threadId);
    const cycle = record.cycle!;
    const reviews = record.state.reviews.filter((entry) => entry.cycle === cycle.number);
    const at = yield* now;
    const summary = record.state.setup.outcome === "summary";
    const publishing = checkoutsToPublish(record, changedCheckouts(yield* checkoutsOf(record)));
    if (publishing.length === 0 && !summary) {
      yield* update(threadId, (current) => endCycle(current, "Nothing to publish.", at));
      return;
    }
    const mode = publishMode(record);
    if (publishing.length > 0 && mode === "wait") {
      yield* update(threadId, (current) => ({
        ...current,
        cycle: { ...current.cycle!, phase: "held" },
        state: {
          ...current.state,
          status: "waiting",
          detail: "Guard held this change. Open the PR anyway, or ask for fixes.",
        },
      }));
      return;
    }
    const results = yield* Effect.forEach(publishing, (checkout, index) =>
      publishCheckout({
        record,
        checkout,
        actionId: `${ID_PREFIX}${threadId}:${cycle.number}${index === 0 ? "" : `:${index}`}`,
        draft: mode === "draft",
        reviews,
      }),
    );
    if (summary && reviews.length > 0) yield* sendSummary(threadId, reviews);
    const settled = results.flatMap((result) =>
      result.failed || result.settledAt === null
        ? []
        : [{ path: result.path, fingerprint: result.settledAt }],
    );
    const fingerprint = yield* fingerprintOf({
      ...record,
      checkouts: settleCheckouts(record.checkouts, settled),
    });
    const details = results.flatMap((result) =>
      result.detail === null
        ? []
        : [results.length === 1 ? result.detail : `\`${result.name}\`: ${result.detail}`],
    );
    const opened =
      results.find((result) => result.own && result.url !== null) ??
      results.find((result) => result.url !== null);
    yield* update(threadId, (current) => {
      const ended = endCycle(
        current,
        details.length === 0 ? null : details.join(" "),
        at,
        results.some((result) => result.failed) ? "failed" : "idle",
      );
      return {
        ...ended,
        checkouts: settleCheckouts(current.checkouts, settled),
        reviewedFingerprint: fingerprint ?? current.reviewedFingerprint,
        state: {
          ...ended.state,
          pullRequest:
            opened?.url == null
              ? current.state.pullRequest
              : { url: opened.url, draft: mode === "draft" },
        },
      };
    });
  });

  /** Drives a thread's cycle until it ends or waits for the user. */
  const drive = Effect.fn("AgentRoles.drive")(function* (threadId: string) {
    while (true) {
      const record = yield* getRecord(threadId);
      if (!isCycleActive(record.cycle)) return;
      switch (record.cycle!.phase) {
        case "findings":
          yield* findingsRound(threadId);
          break;
        case "responding":
          yield* awaitResponses(threadId);
          break;
        case "guard":
          yield* guardStep(threadId);
          break;
        case "outcome":
          yield* outcome(threadId);
          break;
      }
    }
  });

  const startDriving = (threadId: string) =>
    FiberMap.run(
      loops,
      threadId,
      drive(threadId).pipe(
        Effect.catch((error: AgentRolesError) =>
          now.pipe(
            Effect.flatMap((at) =>
              update(threadId, (current) => endCycle(current, error.message, at, "failed")),
            ),
            Effect.ignore,
          ),
        ),
      ),
    ).pipe(Effect.asVoid);

  const stopCycle = Effect.fn("AgentRoles.stopCycle")(function* (threadId: string, detail: string) {
    yield* FiberMap.remove(loops, threadId);
    const record = yield* getRecord(threadId);
    for (const [id, turn] of Object.entries(record.turns)) {
      yield* threads
        .interruptThread({
          projectId: ProjectId.make(record.state.projectId),
          threadId: ThreadId.make(turn.threadId),
          commandId: CommandId.make(`${ID_PREFIX}stop:${threadId}:${record.seq}:${id}`),
          reason: "Its review stopped",
          runId: turn.turnId as RunId,
        })
        .pipe(Effect.ignore);
    }
    const at = yield* now;
    yield* update(threadId, (current) => endCycle(current, detail, at));
  });

  /** Starts a cycle when the setup asks for one and the checkout changed since the last. */
  const maybeStartCycle = Effect.fn("AgentRoles.maybeStartCycle")(function* (
    threadId: string,
    force: boolean,
  ) {
    const record = yield* getRecord(threadId);
    const allRoles = yield* roles();
    if (pullRequestsWait(record, allRoles) === null) {
      if (force) return yield* fail("This thread has no reviewers.");
      return;
    }
    if (isCycleActive(record.cycle)) {
      if (force) return yield* fail("The reviewers are already at work.");
      return;
    }
    if (!force) {
      const { runtimeRequests } = yield* threads
        .getThreadRecords(ThreadId.make(threadId), ["runtimeRequests"])
        .pipe(Effect.orElseSucceed(() => ({ runtimeRequests: [] })));
      // The main agent asked the user something; its work is not done.
      if (runtimeRequests.some((request) => request.status === "pending")) return;
    }
    const fingerprint = yield* fingerprintOf(record);
    if (fingerprint === null) {
      if (force) return yield* fail("There are no changes to review.");
      return;
    }
    if (!force && fingerprint === record.reviewedFingerprint) return;
    const at = yield* now;
    yield* update(threadId, (current) => startCycle(current, allRoles, fingerprint, at));
    yield* startDriving(threadId);
  });

  const pullRequestsWaitFor = Effect.fn("AgentRoles.pullRequestsWait")(function* (
    threadId: string,
  ) {
    const record = (yield* SubscriptionRef.get(records)).get(threadId);
    return record === undefined ? null : pullRequestsWait(record, yield* roles());
  });

  const queueCheckoutFor = Effect.fn("AgentRoles.queueCheckout")(function* (input: {
    readonly threadId: string;
    readonly path: string;
    readonly projectId: string;
  }) {
    yield* update(input.threadId, (current) =>
      queueCheckout(current, { path: input.path, projectId: input.projectId }),
    );
  });

  const control = Effect.fn("AgentRoles.control")(function* (input: AgentRolesControlInput) {
    const record = yield* getRecord(input.threadId);
    switch (input.action) {
      case "review":
        return yield* maybeStartCycle(input.threadId, true);
      case "stop":
        if (!isCycleActive(record.cycle) && record.cycle?.phase !== "held") return;
        return yield* stopCycle(input.threadId, "Stopped.");
      case "publish":
      case "publish_draft": {
        if (record.cycle?.phase !== "held") return yield* fail("No pull request waits to open.");
        yield* update(input.threadId, (current) => ({
          ...current,
          cycle: {
            ...current.cycle!,
            phase: "outcome",
            publishAs: input.action === "publish" ? "ready" : "draft",
          },
          state: { ...current.state, status: "publishing", detail: null },
        }));
        return yield* startDriving(input.threadId);
      }
    }
  });

  /** Notes that a user message carried the thread's setup chip. */
  const markDelivered = Effect.fn("AgentRoles.markDelivered")(function* (
    record: ThreadRecord,
    messageId: string,
  ) {
    if (record.state.deliveredKey === record.state.instructionsKey) return;
    const found = yield* threads
      .getThreadRecords(ThreadId.make(record.state.threadId), ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    const text = found?.messages.find((message) => message.id === messageId)?.text ?? "";
    const key = [...text.matchAll(SETUP_CHIP)].at(-1)?.[1];
    if (key === undefined) return;
    yield* update(record.state.threadId, (current) => ({
      ...current,
      state: { ...current.state, deliveredKey: key },
    }));
  });

  const answerQuestion = Effect.fn("AgentRoles.answerQuestion")(function* (
    threadId: string,
    requestId: RuntimeRequestId,
  ) {
    const all = yield* SubscriptionRef.get(records);
    const main = agentRoleMainThreadId(threadId);
    const reviewer = main !== threadId && all.has(main);
    if (!reviewer && all.get(threadId)?.state.setup.autonomous !== true) return;
    const { turnItems } = yield* threads
      .getThreadRecords(ThreadId.make(threadId), ["turnItems"])
      .pipe(Effect.orElseSucceed(() => ({ turnItems: [] })));
    const item = turnItems.find(
      (candidate) => candidate.type === "user_input_request" && candidate.requestId === requestId,
    );
    if (item?.type !== "user_input_request") return;
    yield* threads
      .dispatch({
        type: "runtime-request.respond",
        threadId: ThreadId.make(threadId),
        commandId: CommandId.make(`${ID_PREFIX}answer:${threadId}:${requestId}`),
        requestId,
        answers: Object.fromEntries(
          item.questions.map((question) => [question.id, autoAnswer(question)]),
        ),
      })
      .pipe(Effect.ignore);
  });

  const handle = Effect.fn("AgentRoles.handle")(function* (event: OrchestrationV2DomainEvent) {
    if (
      event.type === "runtime-request.updated" &&
      event.payload.kind === "user_input" &&
      event.payload.status === "pending"
    ) {
      return yield* answerQuestion(event.threadId, event.payload.id);
    }
    if (event.type !== "run.updated") return;
    const record = (yield* SubscriptionRef.get(records)).get(event.threadId);
    const run = event.payload;
    if (record === undefined || run.userMessageId.startsWith(ID_PREFIX)) return;
    if (LIVE_RUN.has(run.status)) {
      yield* markDelivered(record, run.userMessageId);
      // A new turn (the user's, or a pull request watch's) makes a running or held review stale.
      if (isCycleActive(record.cycle) || record.cycle?.phase === "held") {
        yield* stopCycle(event.threadId, "Review stopped: a new message arrived.");
      }
      return;
    }
    if (run.status === "completed") yield* maybeStartCycle(event.threadId, false);
  });

  yield* forkParked(
    Stream.runForEach(threads.streamDomainEvents, (event) =>
      handle(event).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Agent roles could not handle a thread event", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Agent roles thread event stream failed", { cause }),
      ),
    ),
  );

  const usage = Effect.fn("AgentRoles.usage")(function* (threadId: string) {
    const record = yield* getRecord(threadId);
    const doc = yield* SubscriptionRef.get(documentRef);
    const roleName = (roleId: string) =>
      doc.roles.find((role) => role.id === roleId)?.name ?? roleId;
    const entries = [["main", threadId] as const, ...Object.entries(record.state.roleThreads)];
    const roles = yield* Effect.forEach(
      entries,
      ([roleId, roleThreadId]) =>
        threads.getThreadShell(ThreadId.make(roleThreadId)).pipe(
          Effect.map((shell) => shell?.usage ?? null),
          Effect.orElseSucceed(() => null),
          Effect.map((summary) => ({
            roleId,
            roleName: roleId === "main" ? "Main agent" : roleName(roleId),
            threadId: roleThreadId,
            usage: summary,
          })),
        ),
      { concurrency: 4 },
    );
    return { total: sumUsage(roles.map((role) => role.usage)), roles };
  });

  // Cycles that were going when the server stopped go on.
  for (const record of (yield* SubscriptionRef.get(records)).values()) {
    if (isCycleActive(record.cycle)) yield* startDriving(record.state.threadId);
  }

  return AgentRoles.of({
    document: SubscriptionRef.changes(documentRef),
    saveRole,
    deleteRole,
    resetBuiltins,
    setThreadSetup,
    thread: (threadId) =>
      SubscriptionRef.changes(records).pipe(
        Stream.map((all) => all.get(threadId)?.state ?? null),
        Stream.changesWith((left, right) => left === right),
      ),
    active: SubscriptionRef.changes(records).pipe(
      Stream.map((all) =>
        [...all.values()].flatMap(({ state }): ReadonlyArray<AgentRolesActiveThread> =>
          isThreadReviewBusy(state.status) && state.startedAt !== null
            ? [{ threadId: state.threadId, status: state.status, startedAt: state.startedAt }]
            : [],
        ),
      ),
      Stream.changesWith(
        (left, right) =>
          left.length === right.length &&
          left.every(
            (entry, index) =>
              entry.threadId === right[index]!.threadId &&
              entry.status === right[index]!.status &&
              entry.startedAt === right[index]!.startedAt,
          ),
      ),
    ),
    control,
    pullRequestsWait: pullRequestsWaitFor,
    queueCheckout: queueCheckoutFor,
    usage,
  });
});

export const layer = Layer.effect(AgentRoles, make).pipe(Layer.provide(ProcessRunner.layer));
