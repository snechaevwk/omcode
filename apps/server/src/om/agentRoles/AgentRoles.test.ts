import * as NodeServices from "@effect/platform-node/NodeServices";
import { EventId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import {
  gitManagerTestLayer,
  pullRequestServiceTestLayer,
  v2PullRequestThread,
} from "../../../testkit/PullRequestFixtures.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestWatchService from "../../pullRequest/PullRequestWatchService.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as AgentRoles from "./AgentRoles.ts";

const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");
const INSTANCE = ProviderInstanceId.make("codex");

const git = Effect.fn("AgentRoles.test.git")(function* (cwd: string, ...args: string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    ),
  );
  expect(code).toBe(0);
});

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
        yield* git(dir, "init", "--quiet", "--initial-branch=main");
        yield* fs.writeFileString(path.join(dir, "README.md"), "readme\n");
        yield* git(dir, "add", ".");
        yield* git(dir, "commit", "--quiet", "-m", "init");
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
        Layer.effect(
          ThreadManagement.ThreadManagementService,
          Effect.map(ThreadManagement.ThreadManagementService, (real) => ({
            ...real,
            getThreadShell: () => Effect.succeed(thread),
            streamDomainEvents: Stream.fromQueue(events),
          })),
        ),
        gitManagerTestLayer({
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
        PullRequestWatchService.layer.pipe(Layer.provide(pullRequestServiceTestLayer({}))),
        Layer.effect(
          TaskFolders.TaskFolders,
          Effect.map(TaskFolders.TaskFolders, (real) => ({
            ...real,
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
          })),
        ),
      ).pipe(
        Layer.provideMerge(
          McpToolkitSupport.makeMcpTestBaseLayer({ prefix: "t3-agent-roles-state-" }),
        ),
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
        yield* fs.writeFileString(path.join(service, "retry.ts"), "export const retries = 3;\n");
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
        yield* fs.writeFileString(path.join(hub, "notes.md"), "notes\n");
        yield* fs.writeFileString(path.join(sibling, "app.ts"), "export {};\n");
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
        yield* fs.writeFileString(path.join(service, "retry.ts"), "export const retries = 5;\n");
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
