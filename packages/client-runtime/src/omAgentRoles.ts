/**
 * Agent roles (OM Code fork feature): the roles document, a thread's setup and review state, and
 * the commands that change them. Shared by web and mobile.
 */
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "./connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./state/runtime.ts";

export function createAgentRolesAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  // Edits to one document go one at a time, so a slow save cannot be overtaken by the next.
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial" as const,
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  };
  const thread = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:om:agent-roles-thread",
    tag: WS_METHODS.omAgentRolesSubscribeThread,
  });
  return {
    document: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:om:agent-roles",
      tag: WS_METHODS.omAgentRolesSubscribe,
    }),
    thread,
    active: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:om:agent-roles-active",
      tag: WS_METHODS.omAgentRolesSubscribeActive,
    }),
    // Read again whenever a review moves; a reviewer's tokens land when its turn ends.
    usage: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:om:agent-roles-usage",
      tag: WS_METHODS.omAgentRolesUsage,
      refreshIntervalMs: 30_000,
      refreshTrigger: ({ environmentId, input }) =>
        Atom.make((get) => {
          const current = AsyncResult.getOrElse(get(thread({ environmentId, input })), () => null);
          return current?.state == null
            ? null
            : `${current.state.updatedAt}:${current.state.status}`;
        }),
    }),
    saveRole: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-roles:save-role",
      tag: WS_METHODS.omAgentRolesSaveRole,
      scheduler,
      concurrency,
    }),
    deleteRole: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-roles:delete-role",
      tag: WS_METHODS.omAgentRolesDeleteRole,
      scheduler,
      concurrency,
    }),
    resetBuiltins: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-roles:reset-builtins",
      tag: WS_METHODS.omAgentRolesResetBuiltins,
      scheduler,
      concurrency,
    }),
    setThreadSetup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-roles:set-thread-setup",
      tag: WS_METHODS.omAgentRolesSetThreadSetup,
    }),
    control: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:om:agent-roles:control",
      tag: WS_METHODS.omAgentRolesControl,
    }),
  };
}
