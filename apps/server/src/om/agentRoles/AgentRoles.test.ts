// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  EventId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as GitManager from "../../git/GitManager.ts";
import { v2PullRequestThread } from "../../orchestration-v2/testkit/pullRequestFixtures.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as AgentRoles from "./AgentRoles.ts";

const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");
const INSTANCE = ProviderInstanceId.make("codex");

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
    ].concat(args),
    { cwd, stdio: "pipe" },
  );

/** A repository on `main` with one commit, so its changes are what is uncommitted. */
const repository = (dir: string) => {
  git(dir, "init", "--quiet", "--initial-branch=main");
  NodeFS.writeFileSync(`${dir}/README.md`, "readme\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
};

const completedTurn = (turn: number): OrchestrationV2DomainEvent => {
  const at = DateTime.makeUnsafe("2026-12-11T12:00:00.000Z");
  const run: OrchestrationV2Run = {
    id: RunId.make(`run-${turn}`),
    threadId: THREAD_ID,
    ordinal: turn,
    providerInstanceId: INSTANCE,
    modelSelection: { instanceId: INSTANCE, model: "gpt-5" },
    providerThreadId: null,
    userMessageId: MessageId.make(`user-message-${turn}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: at,
    startedAt: at,
    completedAt: at,
    checkpointId: null,
    contextHandoffId: null,
  };
  return {
    id: EventId.make(`event:run-${turn}`),
    type: "run.updated",
    threadId: THREAD_ID,
    runId: run.id,
    occurredAt: at,
    payload: run,
  };
};

describe("agent roles with several checkouts", () => {
  it.live("reviews and publishes the checkouts a turn changed, its own first", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-agent-roles-" }),
      );
      const hub = path.join(root, "hub");
      const service = path.join(root, "service");
      const sibling = path.join(root, "sibling");
      for (const dir of [hub, service, sibling]) {
        yield* fs.makeDirectory(dir);
        repository(dir);
      }

      const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
      const published = yield* Queue.unbounded<{
        readonly cwd: string;
        readonly projectId: string;
        readonly featureBranch: boolean | undefined;
      }>();
      const thread = v2PullRequestThread({
        id: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Fix retry",
        modelSelection: { instanceId: INSTANCE, model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: hub,
        pullRequests: [],
        createdAt: "2026-12-11T00:00:00.000Z",
        updatedAt: "2026-12-11T00:00:00.000Z",
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        latestUserMessageAt: "2026-12-11T00:00:00.000Z",
      });
      const dependencies = Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-agent-roles-state-" }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(thread),
          getThreadRecords: () =>
            Effect.succeed({ messages: [], runtimeRequests: [], turnItems: [] } as never),
          streamDomainEvents: Stream.fromQueue(events),
        }),
        Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedNone,
        }),
        Layer.mock(GitManager.GitManager)({
          runStackedAction: (input) =>
            Queue.offer(published, {
              cwd: input.cwd,
              projectId: input.projectId ?? "",
              featureBranch: input.featureBranch,
            }).pipe(
              Effect.as({
                pr: {
                  status: "created",
                  url: `https://github.com/acme/${path.basename(input.cwd)}/pull/1`,
                },
              } as never),
            ),
        }),
        Layer.mock(PullRequestWatchService.PullRequestWatchService)({
          setWatching: () => Effect.void as never,
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        }),
        Layer.mock(TaskFolders.TaskFolders)({
          find: () =>
            Effect.succeed({
              root,
              projectId: PROJECT_ID,
              projectRoot: hub,
              anchor: hub,
              projectPath: hub,
              projectIsWorktree: false,
              repositories: [{ repositoryPath: sibling, worktreePath: sibling, name: "sibling" }],
            }),
        }),
      );

      yield* Effect.gen(function* () {
        const roles = yield* AgentRoles.AgentRoles;
        yield* roles.setThreadSetup({
          threadId: THREAD_ID,
          projectId: PROJECT_ID,
          setup: { plan: false, reviewers: [], autonomous: false, outcome: "pull_request" },
        });
        expect(yield* roles.pullRequestsWait(THREAD_ID)).toEqual({ reviewers: false });

        // The hub is clean: only the checkout the main agent asked a pull request for changed.
        NodeFS.writeFileSync(path.join(service, "retry.ts"), "export const retries = 3;\n");
        yield* roles.queueCheckout({ threadId: THREAD_ID, path: service, projectId: "project-2" });
        yield* Queue.offer(events, completedTurn(1));
        expect(yield* Queue.take(published)).toEqual({
          cwd: service,
          projectId: "project-2",
          featureBranch: true,
        });

        // A turn that ends while a cycle still runs starts none, so wait for this one to end.
        yield* roles.thread(THREAD_ID).pipe(
          Stream.filter((state) => state?.cycle === 1 && state.status === "idle"),
          Stream.take(1),
          Stream.runDrain,
        );

        // Next turn changes the hub and the task folder's other repository too.
        NodeFS.writeFileSync(path.join(hub, "notes.md"), "notes\n");
        NodeFS.writeFileSync(path.join(sibling, "app.ts"), "export {};\n");
        yield* Queue.offer(events, completedTurn(2));
        // The service checkout is unchanged since OM Code published it, so it is left alone.
        const next = [yield* Queue.take(published), yield* Queue.take(published)];
        expect(next.map((entry) => entry.cwd)).toEqual([hub, sibling]);
        expect(next.map((entry) => entry.projectId)).toEqual([PROJECT_ID, PROJECT_ID]);
        yield* roles.thread(THREAD_ID).pipe(
          Stream.filter((state) => state?.cycle === 2 && state.status === "idle"),
          Stream.take(1),
          Stream.runDrain,
        );

        // Once it changes again, it is reviewed and published with the rest.
        NodeFS.writeFileSync(path.join(service, "retry.ts"), "export const retries = 5;\n");
        yield* Queue.offer(events, completedTurn(3));
        const third = [
          yield* Queue.take(published),
          yield* Queue.take(published),
          yield* Queue.take(published),
        ];
        expect(third.map((entry) => entry.cwd)).toEqual([hub, sibling, service]);
        expect(third.at(-1)?.projectId).toBe("project-2");
      }).pipe(Effect.provide(AgentRoles.layer.pipe(Layer.provide(dependencies))));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
