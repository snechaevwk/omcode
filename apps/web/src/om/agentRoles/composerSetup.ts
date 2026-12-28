// The chip that carries a thread's setup to its main agent on a user message: on a new thread's
// first message, and on the next message after the setup changed. The text the user typed stays
// as it is; the agent reads the instructions from the chip.
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  type AgentRole,
  OM_THREAD_SETUP_CONTEXT_KIND,
  type ThreadSetup,
  threadSetupIsActive,
} from "@t3tools/contracts/omAgentRoles";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { useGT } from "gt-react";

import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { draftSetup, sentDraftSetup, useSetupChoice } from "./setupChoice";
import { agentRoles } from "./state";

type Translate = ReturnType<typeof useGT>;

/** The setup in a few words, for the chip and the bar. */
function setupSummary(setup: ThreadSetup, roles: ReadonlyArray<AgentRole>, gt: Translate): string {
  const parts: Array<string> = [];
  if (setup.plan) parts.push(gt`Plan first`);
  for (const id of setup.reviewers) {
    const role = roles.find((candidate) => candidate.id === id);
    if (role !== undefined) parts.push(role.name);
  }
  if (setup.autonomous) parts.push(gt`Autonomous`);
  parts.push(setup.outcome === "pull_request" ? gt`Pull request` : gt`Summary`);
  return parts.join(" · ");
}

export interface SetupChip {
  readonly instructions: string;
  readonly instructionsKey: string;
  readonly label: string;
}

export function withSetupChip(
  message: { readonly text: string; readonly context?: OrchestrationMessageContext },
  chip: SetupChip,
): { readonly text: string; readonly context: OrchestrationMessageContext } {
  const contextId = toComposerContextId(`setup-${chip.instructionsKey}`);
  const reference = formatComposerContextReference({
    kind: OM_THREAD_SETUP_CONTEXT_KIND,
    contextId,
    label: chip.label,
  });
  return {
    text: message.text.trim() === "" ? reference : `${message.text}\n\n${reference}`,
    context: {
      version: 1,
      ...(message.context?.guest === undefined ? {} : { guest: message.context.guest }),
      records: [
        ...(message.context?.records ?? []),
        {
          version: 1,
          contextId,
          label: chip.label,
          kind: OM_THREAD_SETUP_CONTEXT_KIND,
          payload: { instructions: chip.instructions },
        },
      ],
    },
  };
}

/**
 * What the composer does before it sends: a new thread's setup is saved first, and a message in a
 * thread whose setup changed since its last chip carries the new one.
 */
export function useSetupChipForSend(environmentId: EnvironmentId, threadId: string | null) {
  const gt = useGT();
  const roles = useEnvironmentQuery(agentRoles.document({ environmentId, input: {} })).data?.roles;
  const state = useEnvironmentQuery(
    threadId === null ? null : agentRoles.thread({ environmentId, input: { threadId } }),
  ).data?.state;
  const setThreadSetup = useAtomCommand(agentRoles.setThreadSetup, {
    label: "thread setup save",
    reportFailure: false,
  });
  return async (input: {
    readonly threadId: string;
    readonly projectId: ProjectId;
    readonly draftId: string | null;
  }): Promise<
    | { readonly _tag: "Chip"; readonly chip: SetupChip | null }
    | {
        readonly _tag: "Failure";
        readonly failure: Exclude<
          AtomCommandResult<unknown, unknown>,
          { readonly _tag: "Success" }
        >;
      }
  > => {
    if (input.draftId !== null) {
      const projectKey = scopedProjectKey({ environmentId, projectId: input.projectId });
      const setup = draftSetup(useSetupChoice.getState(), input.draftId, projectKey);
      sentDraftSetup(input.draftId, projectKey, setup);
      if (!threadSetupIsActive(setup)) return { _tag: "Chip", chip: null };
      const saved = await setThreadSetup({
        environmentId,
        input: { threadId: input.threadId, projectId: input.projectId, setup },
      });
      if (saved._tag !== "Success") return { _tag: "Failure", failure: saved };
      return {
        _tag: "Chip",
        chip: { ...saved.value, label: setupSummary(setup, roles ?? [], gt) },
      };
    }
    if (state == null || state.deliveredKey === state.instructionsKey) {
      return { _tag: "Chip", chip: null };
    }
    return {
      _tag: "Chip",
      chip: {
        instructions: state.instructions,
        instructionsKey: state.instructionsKey,
        label: setupSummary(state.setup, roles ?? [], gt),
      },
    };
  };
}
