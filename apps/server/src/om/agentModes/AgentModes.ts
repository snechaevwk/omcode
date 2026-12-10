// OM Code fork: agent modes. Drives mode runs on plain thread turns, not on the Workflows engine
// (beta upstream). A run is saved after every move and turn command ids derive from the run and
// its step count, so a restart waits for the turn it had started instead of asking again.
import {
  type AgentModeRun,
  type AgentModesActiveRun,
  agentModeRoleThreadId,
  type AgentModeStep,
  type AgentModesControlInput,
  AgentModesDocument,
  AgentModesError,
  type AgentModesFollowUpInput,
  type AgentModesLaunchInput,
  type AgentModesRunUsage,
  type AgentRole,
  agentModeRoles,
  agentModeRoundStartedAt,
  agentStepOutcomes,
  CommandId,
  MessageId,
  OM_AGENT_MODE_ORIGIN,
  ProjectId,
  type RunId,
  ThreadId,
  validateAgentMode,
} from "@t3tools/contracts";
import { subagentResultForRun } from "@t3tools/provider-core/server/subagentProjection";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import {
  AgentReport,
  applyReport,
  bumpCounter,
  isCycle,
  move,
  nextStep,
  type RunRecord,
  RunRecord as RunRecordSchema,
  startRound,
  stepOf,
} from "./flow.ts";
import { defaultDocument } from "./presets.ts";
import { sumUsage } from "./runUsage.ts";
import {
  nextPlanStepId,
  reportDetails,
  openPullRequestPrompt,
  reportAgainPrompt,
  reportSchema,
  type RunCheckout,
  type RunLinks,
  workCheckouts,
  stepPrompt,
  wrapUpPrompt,
} from "./prompts.ts";

const DOCUMENT_FILE = "om-agent-modes.json";
const RUNS_DIRECTORY = "om-agent-mode-runs";
// A turn can run for hours; each wait is bounded so a missed end is looked for again.
const WAIT_SLICE_MS = 10 * 60 * 1000;
const TEST_TIMEOUT = "30 minutes";
const TEST_OUTPUT_TAIL = 4000;

const fail = (message: string) => new AgentModesError({ message });
const because =
  (what: string) =>
  (cause: unknown): AgentModesError =>
    fail(`${what}: ${cause instanceof Error ? cause.message : String(cause)}`);

const decodeDocument = Schema.decodeUnknownEffect(Schema.fromJsonString(AgentModesDocument));
const encodeDocument = Schema.encodeEffect(Schema.fromJsonString(AgentModesDocument));
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(RunRecordSchema));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(RunRecordSchema));
const decodeReport = Schema.decodeUnknownOption(AgentReport);

/** Starts the lead thread the way the composer's own launch does. */
export type LaunchThread = (
  input: ThreadLaunch.ThreadLaunchInput,
) => Effect.Effect<ThreadLaunch.ThreadLaunchResult, AgentModesError>;

export class AgentModes extends Context.Service<
  AgentModes,
  {
    readonly document: Stream.Stream<AgentModesDocument>;
    readonly saveRole: (role: AgentRole) => Effect.Effect<void, AgentModesError>;
    readonly deleteRole: (id: string) => Effect.Effect<void, AgentModesError>;
    readonly saveMode: (
      mode: AgentModesDocument["modes"][number],
    ) => Effect.Effect<void, AgentModesError>;
    readonly deleteMode: (id: string) => Effect.Effect<void, AgentModesError>;
    readonly resetBuiltins: Effect.Effect<void, AgentModesError>;
    /** Launch the lead thread with the mode's first step and start driving the run. */
    readonly launch: (
      input: AgentModesLaunchInput,
      launchThread: LaunchThread,
    ) => Effect.Effect<ThreadLaunch.ThreadLaunchResult, AgentModesError>;
    readonly run: (runId: string) => Stream.Stream<AgentModeRun | null>;
    /** Runs still going, for the sidebar to show on the threads they started in. */
    readonly activeRuns: Stream.Stream<ReadonlyArray<AgentModesActiveRun>>;
    readonly control: (input: AgentModesControlInput) => Effect.Effect<void, AgentModesError>;
    /** Runs the flow of a run that ended again from its start, for what the user asks next. */
    readonly followUp: (
      input: AgentModesFollowUpInput,
    ) => Effect.Effect<{ readonly sequence: number }, AgentModesError>;
    /** Tokens and estimated cost of every thread the run used, per role and in total. */
    readonly runUsage: (runId: string) => Effect.Effect<AgentModesRunUsage, AgentModesError>;
  }
>()("t3/om/agentModes/AgentModes") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const processes = yield* ProcessRunner.ProcessRunner;
  const environmentId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  const atomic = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const documentPath = path.join(config.stateDir, DOCUMENT_FILE);
  const stored = yield* fs.readFileString(documentPath).pipe(
    Effect.flatMap(decodeDocument),
    Effect.tapError((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.void
        : Effect.logWarning("Agent modes file could not be read; using built-ins until saved", {
            error: String(error),
          }),
    ),
    Effect.option,
  );
  const documentRef = yield* SubscriptionRef.make<AgentModesDocument>(
    Option.getOrElse(stored, defaultDocument),
  );
  const writes = yield* Semaphore.make(1);

  const changeDocument = (
    change: (current: AgentModesDocument) => Effect.Effect<AgentModesDocument, AgentModesError>,
  ) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const next = yield* change(yield* SubscriptionRef.get(documentRef));
        const text = yield* encodeDocument(next).pipe(
          Effect.mapError(because("Could not encode agent modes")),
        );
        yield* atomic(
          writeFileStringAtomically({ filePath: documentPath, contents: `${text}\n` }),
        ).pipe(Effect.mapError(because("Could not save agent modes")));
        yield* SubscriptionRef.set(documentRef, next);
      }),
    );

  const upsert = <A extends { readonly id: string }>(list: ReadonlyArray<A>, item: A) =>
    list.some((entry) => entry.id === item.id)
      ? list.map((entry) => (entry.id === item.id ? item : entry))
      : [...list, item];

  const saveRole = Effect.fn("AgentModes.saveRole")(function* (role: AgentRole) {
    if (role.name.trim() === "") return yield* fail("The role needs a name.");
    yield* changeDocument((current) =>
      Effect.succeed({ ...current, roles: upsert(current.roles, role) }),
    );
  });

  const deleteRole = Effect.fn("AgentModes.deleteRole")(function* (id: string) {
    yield* changeDocument((current) => {
      const users = current.modes.filter((mode) => mode.steps.some((step) => step.role === id));
      return users.length > 0
        ? Effect.fail(fail(`The role is used by ${users.map((mode) => mode.name).join(", ")}.`))
        : Effect.succeed({ ...current, roles: current.roles.filter((role) => role.id !== id) });
    });
  });

  const saveMode = Effect.fn("AgentModes.saveMode")(function* (
    mode: AgentModesDocument["modes"][number],
  ) {
    yield* changeDocument((current) => {
      const problems = validateAgentMode(mode, current.roles);
      return problems.length > 0
        ? Effect.fail(fail(problems.map((problem) => problem.message).join(" ")))
        : Effect.succeed({ ...current, modes: upsert(current.modes, mode) });
    });
  });

  const deleteMode = Effect.fn("AgentModes.deleteMode")(function* (id: string) {
    yield* changeDocument((current) =>
      Effect.succeed({ ...current, modes: current.modes.filter((mode) => mode.id !== id) }),
    );
  });

  const resetBuiltins = changeDocument((current) => {
    const builtins = defaultDocument();
    return Effect.succeed({
      ...current,
      roles: builtins.roles.reduce((roles, role) => upsert(roles, role), current.roles),
      modes: builtins.modes.reduce((modes, mode) => upsert(modes, mode), current.modes),
    });
  });

  const runsDirectory = path.join(config.stateDir, RUNS_DIRECTORY);
  const runFile = (runId: string) => path.join(runsDirectory, `${encodeURIComponent(runId)}.json`);
  yield* fs.makeDirectory(runsDirectory, { recursive: true }).pipe(Effect.ignore);
  const loaded = yield* fs.readDirectory(runsDirectory).pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
    Effect.flatMap((names) =>
      Effect.forEach(
        names.filter((name) => name.endsWith(".json")),
        (name) =>
          fs
            .readFileString(path.join(runsDirectory, name))
            .pipe(Effect.flatMap(decodeRecord), Effect.option),
      ),
    ),
  );
  const records = yield* SubscriptionRef.make<ReadonlyMap<string, RunRecord>>(
    new Map(
      loaded.flatMap((record) =>
        Option.isSome(record) ? [[record.value.run.runId, record.value]] : [],
      ),
    ),
  );
  const saving = yield* Semaphore.make(1);
  const loops = yield* FiberMap.make<string>();

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const getRecord = (runId: string) =>
    SubscriptionRef.get(records).pipe(
      Effect.flatMap((all) => {
        const record = all.get(runId);
        return record === undefined
          ? Effect.fail(fail("This run no longer exists."))
          : Effect.succeed(record);
      }),
    );

  const save = (record: RunRecord) =>
    saving.withPermits(1)(
      Effect.gen(function* () {
        const next: RunRecord = { ...record, run: { ...record.run, updatedAt: yield* now } };
        const text = yield* encodeRecord(next).pipe(
          Effect.mapError(because("Could not encode the run")),
        );
        yield* atomic(
          writeFileStringAtomically({ filePath: runFile(next.run.runId), contents: text }),
        ).pipe(Effect.mapError(because("Could not save the run")));
        yield* SubscriptionRef.update(records, (all) => new Map(all).set(next.run.runId, next));
        return next;
      }),
    );

  const roleOf = (record: RunRecord, id: string | undefined) =>
    record.run.roles.find((role) => role.id === id);
  const planStepLabel = (record: RunRecord, id: string) => {
    const planStep = record.run.plan?.steps.find((candidate) => candidate.id === id);
    return planStep === undefined ? id : `${id}: ${planStep.title}`;
  };
  const leadRoleId = (record: RunRecord) => stepOf(record.run.mode, record.run.mode.start)?.role;

  /** Waits for a turn to end and returns how it ended. */
  const waitFor = Effect.fn("AgentModes.waitFor")(function* (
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

  const replyOf = (threadId: string, run: Parameters<typeof subagentResultForRun>[1]) =>
    threads
      .getThreadRecords(ThreadId.make(threadId), ["messages", "turnItems", "providerTurns"])
      .pipe(
        Effect.map((found) => subagentResultForRun(found, run).text),
        Effect.orElseSucceed(() => ""),
      );

  /** Sends `text` as a new turn of the thread the role works in, starting it if it has none. */
  const sendTurn = Effect.fn("AgentModes.sendTurn")(function* (
    record: RunRecord,
    role: AgentRole,
    text: string,
    outputSchema: ReturnType<typeof reportSchema> | undefined,
    attempt: number,
  ) {
    const run = record.run;
    const id = `om-agent-mode:${run.runId}:${record.seq}:${attempt}`;
    const known = run.roleThreads[role.id];
    if (known !== undefined) {
      const sent = yield* threads
        .sendToThread({
          projectId: ProjectId.make(run.projectId),
          commandId: CommandId.make(id),
          threadId: ThreadId.make(known),
          messageId: MessageId.make(id),
          text,
          attachments: [],
          mode: "queue",
          ...(outputSchema === undefined ? {} : { outputSchema }),
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(Effect.mapError(because(`Could not send to the ${role.name}`)));
      return { threadId: known, turnId: sent.run.id as string };
    }
    const lead = yield* threads
      .getThreadShell(ThreadId.make(run.runId))
      .pipe(Effect.mapError(because("Could not read the lead thread")));
    if (lead === null) return yield* fail("The lead thread no longer exists.");
    const threadId = agentModeRoleThreadId(run.runId, role.id);
    const launched = yield* launches
      .launch({
        commandId: CommandId.make(id),
        threadId: ThreadId.make(threadId),
        projectId: ProjectId.make(run.projectId),
        title: `${run.mode.name} · ${role.name}`,
        titleRenamed: true,
        modelSelection: role.model ?? lead.modelSelection,
        runtimeMode: role.runtimeMode ?? lead.runtimeMode,
        interactionMode: "default",
        workspaceStrategy:
          lead.worktreePath === null
            ? { type: "root" }
            : {
                type: "existing_worktree",
                worktreePath: lead.worktreePath,
                ...(lead.branch === null ? {} : { branch: lead.branch }),
              },
        initialMessage: {
          messageId: MessageId.make(id),
          text,
          attachments: [],
          ...(outputSchema === undefined ? {} : { outputSchema }),
        },
        createdBy: "system",
        creationSource: "server",
        workflowRun: {
          environmentId,
          runId: run.runId,
          workflow: OM_AGENT_MODE_ORIGIN,
          step: role.name,
        },
      })
      .pipe(Effect.mapError(because(`Could not start the ${role.name}'s thread`)));
    const turn = launched.projection.runs.find((candidate) => candidate.userMessageId === id);
    if (turn === undefined) return yield* fail(`The ${role.name}'s thread started without a turn.`);
    return { threadId: launched.threadId as string, turnId: turn.id as string };
  });

  /** The checkout the run's threads share: the lead thread's worktree, or the project's root. */
  const checkoutOf = Effect.fn("AgentModes.checkoutOf")(function* (record: RunRecord) {
    const lead = yield* threads
      .getThreadShell(ThreadId.make(record.run.runId))
      .pipe(Effect.orElseSucceed(() => null));
    const project = yield* projects
      .getById(ProjectId.make(record.run.projectId))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const checkout: RunCheckout = {
      path: lead?.worktreePath ?? (Option.isSome(project) ? project.value.workspaceRoot : null),
      branch: lead?.branch ?? null,
    };
    return checkout;
  });

  /** Runs one agent step to its report, resuming a turn already under way. */
  const agentStep = Effect.fn("AgentModes.agentStep")(function* (
    start: RunRecord,
    step: AgentModeStep,
    role: AgentRole,
  ) {
    let record = start;
    const schema = reportSchema(step);
    if (record.turn === null) {
      record = yield* save({ ...record, seq: record.seq + 1 });
      const prompt = stepPrompt(record, step, role, yield* checkoutOf(record));
      const turn = yield* sendTurn(record, role, prompt, schema, 0);
      record = yield* save({
        ...record,
        turn: { ...turn, attempt: 0 },
        run: {
          ...record.run,
          roleThreads: { ...record.run.roleThreads, [role.id]: turn.threadId },
        },
      });
    }
    while (true) {
      const turn = record.turn!;
      const ended = yield* waitFor(record.run.projectId, turn.threadId, turn.turnId);
      if (ended.status !== "completed") {
        return yield* fail(`The ${role.name}'s turn ended as ${ended.status}.`);
      }
      const report = Option.filter(
        ended.output === undefined ? Option.none() : decodeReport(ended.output.value),
        (candidate) => agentStepOutcomes(step).includes(candidate.outcome),
      );
      if (Option.isSome(report)) return { record, report: report.value, threadId: turn.threadId };
      if (turn.attempt >= 1) return yield* fail(`The ${role.name} ended without a report.`);
      const again = yield* sendTurn(record, role, reportAgainPrompt, schema, 1);
      record = yield* save({
        ...record,
        turn: { ...again, attempt: 1 },
        run: bumpCounter(record.run, "reportRetries"),
      });
    }
  });

  /** Runs each work checkout's tests there; the step fails when any of them fails. */
  const runTests = Effect.fn("AgentModes.runTests")(function* (
    record: RunRecord,
    step: AgentModeStep,
  ) {
    const thread = yield* checkoutOf(record);
    const runs = workCheckouts(record, thread)
      .map((checkout) => ({
        cwd: checkout.path ?? undefined,
        command: step.command?.trim() || checkout.testCommand?.trim() || "",
      }))
      .filter((entry) => entry.command !== "");
    if (runs.length === 0)
      return { outcome: "pass", summary: "No test command; skipped.", output: null };
    const windows = (yield* HostProcess.Platform) === "win32";
    const environment = yield* HostProcess.Environment;
    const results = yield* Effect.forEach(runs, ({ command, cwd }) =>
      processes
        .run({
          command: windows ? "cmd" : "sh",
          args: windows ? ["/c", command] : ["-c", command],
          cwd,
          timeout: TEST_TIMEOUT,
          timeoutBehavior: "timedOutResult",
          outputMode: "truncate",
          env: { ...environment, CI: "1" },
        })
        .pipe(
          Effect.mapError(because(`Could not run \`${command}\``)),
          Effect.map((result) => {
            const at = runs.length > 1 && cwd !== undefined ? ` in \`${cwd}\`` : "";
            const passed = !result.timedOut && result.code === 0;
            return {
              passed,
              summary: passed
                ? `\`${command}\`${at} passed.`
                : result.timedOut
                  ? `\`${command}\`${at} did not finish within ${TEST_TIMEOUT}.`
                  : `\`${command}\`${at} failed with exit code ${String(result.code)}.`,
              output: `${result.stdout}\n${result.stderr}`.trim(),
            };
          }),
        ),
    );
    const failed = results.filter((result) => !result.passed);
    return {
      outcome: failed.length === 0 ? "pass" : "fail",
      summary: results.map((result) => result.summary).join(" "),
      output:
        failed.length === 0
          ? null
          : failed
              .map((result) => `${result.summary}\n${result.output}`)
              .join("\n\n")
              .slice(-TEST_OUTPUT_TAIL),
    };
  });

  /** The run's role threads, as links, and the pull requests its threads linked. */
  const runLinks = Effect.fn("AgentModes.runLinks")(function* (record: RunRecord) {
    const run = record.run;
    const others = Object.entries(run.roleThreads).filter(([, threadId]) => threadId !== run.runId);
    const shells = yield* Effect.forEach(
      [run.runId, ...others.map(([, threadId]) => threadId)],
      (id) => threads.getThreadShell(ThreadId.make(id)).pipe(Effect.orElseSucceed(() => null)),
    );
    const pullRequests = new Set<string>();
    for (const shell of shells) {
      for (const pr of shell?.pullRequests ?? []) pullRequests.add(pr.url);
      if (shell?.linkedPullRequest) pullRequests.add(shell.linkedPullRequest.url);
    }
    const links: RunLinks = {
      threads: others.map(([roleId, threadId]) =>
        formatThreadLink(
          { environmentId, threadId: ThreadId.make(threadId) },
          `${run.mode.name} · ${roleOf(record, roleId)?.name ?? roleId}`,
        ),
      ),
      pullRequests: [...pullRequests],
    };
    return links;
  });

  /**
   * Asks the lead to tell the user how the run went, in the thread they started it in. Skipped
   * when every step ran there already, since its own replies are the result.
   */
  const wrapUp = Effect.fn("AgentModes.wrapUp")(function* (start: RunRecord) {
    const lead = roleOf(start, leadRoleId(start));
    const elsewhere = start.run.history.some((entry) => entry.threadId !== start.run.runId);
    if (lead === undefined || !elsewhere) return;
    const record = yield* save({ ...start, seq: start.seq + 1 });
    yield* sendTurn(
      record,
      lead,
      wrapUpPrompt(record, yield* runLinks(record), yield* checkoutOf(record)),
      undefined,
      0,
    );
  });

  /** Follows `outcome` out of `step`; false when the run stops here. */
  const advance = Effect.fn("AgentModes.advance")(function* (
    record: RunRecord,
    step: AgentModeStep,
    outcome: string,
  ) {
    const next = nextStep(record, step, outcome);
    if (next.type === "end") {
      const done = yield* save({
        ...record,
        run: {
          ...record.run,
          status: "completed",
          current: null,
          detail: "Finished.",
          waiting: null,
        },
      });
      // The run is done either way; a missing summary only costs the user a look at the panel.
      yield* wrapUp(done).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Agent mode run summary was not sent", { error: error.message }),
        ),
      );
      return false;
    }
    const moved = move(record, step.id, next.step, next.handoff, isCycle(step, outcome));
    if (moved.limit !== null) {
      yield* save({
        ...moved.record,
        run: { ...moved.record.run, status: "waiting", waiting: "limit", detail: moved.limit },
      });
      return false;
    }
    yield* save({ ...moved.record, planStep: null });
    return true;
  });

  const historyEntry = (
    step: AgentModeStep,
    by: string,
    outcome: string,
    summary: string,
    threadId: string | null,
    details?: string,
  ) =>
    now.pipe(
      Effect.map((at) => ({
        step: step.id,
        by,
        outcome,
        summary,
        ...(details === undefined ? {} : { details }),
        threadId,
        at,
      })),
    );

  /** Drives the run until it ends or waits for the user. */
  const drive = Effect.fn("AgentModes.drive")(function* (runId: string) {
    while (true) {
      let record = yield* getRecord(runId);
      if (record.run.status !== "running" || record.run.current === null) return;
      const step = stepOf(record.run.mode, record.run.current);
      if (step === undefined) return yield* fail(`Step ${record.run.current} is not in the mode.`);

      if (step.kind === "action" && step.action === "open_pr") {
        const lead = roleOf(record, leadRoleId(record));
        if (lead === undefined) return yield* fail("The mode has no lead role.");
        let turn = record.turn;
        if (turn === null) {
          record = yield* save({ ...record, seq: record.seq + 1 });
          const sent = yield* sendTurn(
            record,
            lead,
            openPullRequestPrompt(record, yield* runLinks(record), yield* checkoutOf(record)),
            undefined,
            0,
          );
          turn = { ...sent, attempt: 0 };
          record = yield* save({ ...record, turn });
        }
        const ended = yield* waitFor(record.run.projectId, turn.threadId, turn.turnId);
        const reply = yield* replyOf(turn.threadId, ended);
        const entry = yield* historyEntry(
          step,
          lead.name,
          ended.status,
          reply.slice(0, 400),
          turn.threadId,
          reply.length > 400 ? reply : undefined,
        );
        yield* save({
          ...record,
          turn: null,
          run: {
            ...record.run,
            history: [...record.run.history, entry],
            status: ended.status === "completed" ? "completed" : "failed",
            current: null,
            detail:
              ended.status === "completed"
                ? "Pull request requested."
                : `The pull request turn ended as ${ended.status}.`,
          },
        });
        return;
      }

      let report: AgentReport;
      let by: string;
      let threadId: string | null = null;
      if (step.kind === "action") {
        const tested = yield* runTests(record, step);
        report = { outcome: tested.outcome, summary: tested.summary };
        by = "tests";
        record = { ...record, testOutput: tested.output };
      } else {
        const role = roleOf(record, step.role);
        if (role === undefined) return yield* fail(`Role ${step.role ?? ""} is not in this run.`);
        by = role.name;
        if (step.foreach === true && record.turn === null) {
          const planStep = record.planStep ?? nextPlanStepId(record);
          record = { ...record, planStep };
        }
        if (step.foreach === true && record.planStep === null) {
          report = { outcome: agentStepOutcomes(step)[0]!, summary: "No plan steps left." };
        } else {
          const done = yield* agentStep(record, step, role);
          record = done.record;
          report = done.report;
          threadId = done.threadId;
        }
      }
      const details = reportDetails(report, {
        ...(step.foreach === true && record.planStep !== null
          ? { planStep: planStepLabel(record, record.planStep) }
          : {}),
        testOutput: step.kind === "action" ? record.testOutput : null,
      });
      const entry = yield* historyEntry(
        step,
        by,
        report.outcome,
        report.summary,
        threadId,
        details,
      );
      const blocker = report.blocker?.trim() ?? "";
      if (blocker !== "") {
        // Held unapplied: a redo starts the step over, Continue anyway applies it then.
        yield* save({
          ...record,
          turn: null,
          note: null,
          held: report,
          run: {
            ...record.run,
            history: [...record.run.history, entry],
            status: "waiting",
            waiting: "blocker",
            detail: blocker,
          },
        });
        return;
      }
      record = applyReport({ ...record, turn: null, note: null }, step, report);
      record = { ...record, run: { ...record.run, history: [...record.run.history, entry] } };
      if (step.approve === true) {
        yield* save({
          ...record,
          held: report,
          run: {
            ...record.run,
            status: "waiting",
            waiting: "approval",
            detail: `${step.id} reported ${report.outcome}. Approve to continue.`,
          },
        });
        return;
      }
      if (!(yield* advance(record, step, report.outcome))) return;
    }
  });

  const startDriving = (runId: string) =>
    FiberMap.run(
      loops,
      runId,
      drive(runId).pipe(
        Effect.catch((error: AgentModesError) =>
          getRecord(runId).pipe(
            Effect.flatMap((record) =>
              save({
                ...record,
                run: { ...record.run, status: "failed", waiting: null, detail: error.message },
              }),
            ),
            Effect.ignore,
          ),
        ),
      ),
    ).pipe(Effect.asVoid);

  const launch = Effect.fn("AgentModes.launch")(function* (
    input: AgentModesLaunchInput,
    launchThread: LaunchThread,
  ) {
    const document = yield* SubscriptionRef.get(documentRef);
    const mode = document.modes.find((candidate) => candidate.id === input.modeId);
    if (mode === undefined) return yield* fail("This agent mode no longer exists.");
    const problems = validateAgentMode(mode, document.roles);
    if (problems.length > 0) return yield* fail(`${mode.name} cannot run: ${problems[0]!.message}`);
    const first = stepOf(mode, mode.start)!;
    const roles = agentModeRoles(mode, document.roles);
    const lead = roles.find((role) => role.id === first.role)!;
    const threadId = input.launch.threadId;
    const message = input.launch.initialMessage;
    if (threadId === undefined || message === undefined) {
      return yield* fail("An agent mode starts with a new thread and a first message.");
    }
    const messageId = message.messageId ?? MessageId.make(`om-agent-mode:${threadId}:0:0`);
    const startedAt = yield* now;
    const fresh: RunRecord = {
      run: {
        runId: threadId,
        projectId: input.launch.projectId,
        mode,
        roles,
        task: message.text,
        status: "running",
        detail: null,
        waiting: null,
        current: mode.start,
        plan: null,
        history: [],
        visits: { [mode.start]: 1 },
        edges: {},
        handoffs: 0,
        roleThreads: { [lead.id]: threadId },
        startedAt,
        updatedAt: startedAt,
      },
      cameFrom: null,
      planStep: null,
      seq: 1,
      turn: null,
      note: null,
      testOutput: null,
      held: null,
      requests: null,
    };
    const launched = yield* launchThread({
      commandId: input.launch.commandId,
      threadId,
      projectId: input.launch.projectId,
      title: input.launch.title,
      ...(input.launch.generateTitle === undefined
        ? {}
        : { generateTitle: input.launch.generateTitle }),
      modelSelection: lead.model ?? input.launch.modelSelection,
      runtimeMode: lead.runtimeMode ?? input.launch.runtimeMode,
      interactionMode: input.launch.interactionMode,
      workspaceStrategy: input.launch.workspaceStrategy,
      initialMessage: {
        messageId,
        text: stepPrompt(fresh, first, lead),
        attachments: message.attachments,
        ...(message.context === undefined ? {} : { context: message.context }),
        outputSchema: reportSchema(first),
      },
      createdBy: "user",
      creationSource: input.launch.creationSource ?? "web",
    });
    const existing = (yield* SubscriptionRef.get(records)).get(threadId);
    if (existing !== undefined) return launched;
    const turn = launched.projection.runs.find(
      (candidate) => candidate.userMessageId === messageId,
    );
    if (turn === undefined)
      return yield* fail("The thread started without a turn for its first message.");
    yield* save({ ...fresh, turn: { threadId, turnId: turn.id, attempt: 0 } });
    yield* startDriving(threadId);
    return launched;
  });

  const control = Effect.fn("AgentModes.control")(function* (input: AgentModesControlInput) {
    const record = yield* getRecord(input.runId);
    const run = record.run;
    if (input.action === "abort") {
      yield* FiberMap.remove(loops, input.runId);
      if (record.turn !== null) {
        yield* threads
          .interruptThread({
            projectId: ProjectId.make(run.projectId),
            threadId: ThreadId.make(record.turn.threadId),
            commandId: CommandId.make(`om-agent-mode:abort:${run.runId}:${record.seq}`),
            reason: "Its agent mode run was aborted",
            runId: record.turn.turnId as RunId,
          })
          .pipe(Effect.ignore);
      }
      yield* save({
        ...record,
        turn: null,
        run: { ...run, status: "cancelled", waiting: null, detail: "Aborted." },
      });
      return;
    }
    if (input.action === "approve") {
      if ((run.waiting !== "approval" && run.waiting !== "blocker") || record.held === null)
        return yield* fail("Nothing waits for approval.");
      const step = stepOf(run.mode, run.current ?? "");
      if (step === undefined) return yield* fail("The step waiting for approval is gone.");
      const unblocked: RunRecord = {
        ...record,
        held: null,
        run: { ...run, status: "running", waiting: null, detail: null },
      };
      const resumed =
        run.waiting === "blocker" ? applyReport(unblocked, step, record.held) : unblocked;
      if (yield* advance(resumed, step, record.held.outcome)) yield* startDriving(run.runId);
      return;
    }
    if (input.action === "redo") {
      if (run.waiting !== "approval" && run.waiting !== "blocker")
        return yield* fail("Only a step waiting for you can be redone.");
      const note = input.note?.trim() ?? "";
      const redone: RunRecord = {
        ...record,
        held: null,
        note: note === "" ? null : note,
        run: {
          ...bumpCounter(run, "redos"),
          status: "running",
          waiting: null,
          detail: null,
          // A redone plan step is pending again, so the role works on it once more.
          plan:
            run.plan === null || record.planStep === null
              ? run.plan
              : {
                  ...run.plan,
                  steps: run.plan.steps.map((planStep) =>
                    planStep.id === record.planStep
                      ? { ...planStep, status: "pending" as const }
                      : planStep,
                  ),
                },
        },
      };
      yield* save(redone);
      yield* startDriving(run.runId);
      return;
    }
    // continue: past a limit (its counters start again) or after a failed step (it is tried again).
    if (run.status !== "failed" && run.waiting !== "limit")
      return yield* fail("The run is not stopped.");
    if (run.current === null) return yield* fail("The run has no step to continue with.");
    yield* save({
      ...record,
      turn: run.status === "failed" ? null : record.turn,
      run: {
        ...bumpCounter(run, run.status === "failed" ? "stepRetries" : "limitOverrides"),
        status: "running",
        waiting: null,
        detail: null,
        edges: {},
        handoffs: 0,
      },
    });
    yield* startDriving(run.runId);
  });

  // Two quick sends must not both find the run ended and start two rounds.
  const followUps = yield* Semaphore.make(1);
  const followUp = Effect.fn("AgentModes.followUp")(function* (input: AgentModesFollowUpInput) {
    return yield* followUps.withPermits(1)(startFollowUp(input));
  });
  const startFollowUp = Effect.fn("AgentModes.startFollowUp")(function* (
    input: AgentModesFollowUpInput,
  ) {
    const record = yield* getRecord(input.runId);
    const run = record.run;
    // A resend after a dropped socket finds its own follow-up already running.
    if (run.followUps?.at(-1)?.messageId === input.messageId) return { sequence: 0 };
    if (run.status === "running" || run.status === "waiting")
      return yield* fail("The run is still going.");
    const first = stepOf(run.mode, run.mode.start);
    const lead = roleOf(record, first?.role);
    if (first === undefined || lead === undefined) return yield* fail("The mode has no lead role.");
    const round = startRound(record, {
      messageId: input.messageId,
      text: input.text,
      at: yield* now,
    });
    const sent = yield* threads
      .sendToThread({
        projectId: ProjectId.make(run.projectId),
        commandId: CommandId.make(`om-agent-mode:${run.runId}:${round.seq}:0`),
        threadId: ThreadId.make(run.runId),
        messageId: input.messageId,
        text: stepPrompt(round, first, lead, yield* checkoutOf(round)),
        attachments: input.attachments,
        ...(input.context === undefined ? {} : { context: input.context }),
        mode: "queue",
        outputSchema: reportSchema(first),
        createdBy: "user",
        creationSource: "web",
      })
      .pipe(Effect.mapError(because("Could not send the follow-up")));
    yield* save({ ...round, turn: { threadId: run.runId, turnId: sent.run.id, attempt: 0 } });
    yield* startDriving(run.runId);
    return { sequence: sent.dispatch.sequence };
  });

  const runUsage = Effect.fn("AgentModes.runUsage")(function* (runId: string) {
    const record = yield* getRecord(runId);
    const roles = yield* Effect.forEach(
      Object.entries(record.run.roleThreads),
      ([roleId, threadId]) =>
        threads.getThreadShell(ThreadId.make(threadId)).pipe(
          Effect.map((shell) => shell?.usage ?? null),
          Effect.orElseSucceed(() => null),
          Effect.map((usage) => ({
            roleId,
            roleName: roleOf(record, roleId)?.name ?? roleId,
            threadId,
            usage,
          })),
        ),
      { concurrency: 4 },
    );
    return { total: sumUsage(roles.map((role) => role.usage)), roles };
  });

  // Runs that were going when the server stopped go on.
  for (const record of (yield* SubscriptionRef.get(records)).values()) {
    if (record.run.status === "running") yield* startDriving(record.run.runId);
  }

  return AgentModes.of({
    document: SubscriptionRef.changes(documentRef),
    saveRole,
    deleteRole,
    saveMode,
    deleteMode,
    resetBuiltins,
    launch,
    activeRuns: SubscriptionRef.changes(records).pipe(
      Stream.map((all) =>
        [...all.values()].flatMap(({ run }): ReadonlyArray<AgentModesActiveRun> =>
          run.status === "running" || run.status === "waiting"
            ? [
                {
                  runId: run.runId,
                  status: run.status,
                  waiting: run.waiting,
                  startedAt: agentModeRoundStartedAt(run),
                },
              ]
            : [],
        ),
      ),
      Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
    ),
    run: (runId) =>
      SubscriptionRef.changes(records).pipe(
        Stream.map((all) => all.get(runId)?.run ?? null),
        Stream.changesWith((left, right) => left === right),
      ),
    control,
    followUp,
    runUsage,
  });
});

export const layer = Layer.effect(AgentModes, make).pipe(Layer.provide(ProcessRunner.layer));
