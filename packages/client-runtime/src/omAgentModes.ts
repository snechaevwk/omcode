/**
 * Agent modes (OM Code fork feature): the roles and modes document, a mode run's live state,
 * and the commands that change them. Shared by web and mobile.
 */
import { WS_METHODS } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import type * as EnvironmentRegistry from "./connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./state/runtime.ts";

export function createAgentModesAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  // Edits to one document go one at a time, so a slow save cannot be overtaken by the next.
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const run = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:om:agent-mode-run",
    tag: WS_METHODS.omAgentModesSubscribeRun,
  });
  return {
    document: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:om:agent-modes",
      tag: WS_METHODS.omAgentModesSubscribe,
    }),
    run,
    activeRuns: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:om:agent-mode-active-runs",
      tag: WS_METHODS.omAgentModesSubscribeActiveRuns,
    }),
    // Read again whenever the run moves; a step's tokens land when its turn ends.
    runUsage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:om:agent-mode-run-usage",
      tag: WS_METHODS.omAgentModesRunUsage,
      refreshIntervalMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        Atom.make((get) => {
          const current = AsyncResult.getOrElse(get(run({ environmentId, input })), () => null);
          return current?.run === null || current === null
            ? null
            : `${current.run.updatedAt}:${current.run.status}`;
        }),
    }),
    saveRole: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-modes:save-role",
      tag: WS_METHODS.omAgentModesSaveRole,
      scheduler,
      concurrency,
    }),
    deleteRole: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-modes:delete-role",
      tag: WS_METHODS.omAgentModesDeleteRole,
      scheduler,
      concurrency,
    }),
    saveMode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-modes:save-mode",
      tag: WS_METHODS.omAgentModesSaveMode,
      scheduler,
      concurrency,
    }),
    deleteMode: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-modes:delete-mode",
      tag: WS_METHODS.omAgentModesDeleteMode,
      scheduler,
      concurrency,
    }),
    resetBuiltins: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-modes:reset-builtins",
      tag: WS_METHODS.omAgentModesResetBuiltins,
      scheduler,
      concurrency,
    }),
    control: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-mode-run:control",
      tag: WS_METHODS.omAgentModesControl,
    }),
  };
}
