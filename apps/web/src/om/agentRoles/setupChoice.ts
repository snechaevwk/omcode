// How a new thread's draft is set up, and the setup a project's next draft starts from: the one
// last sent there. A thread's own setup lives on the server once it exists.
import { DEFAULT_THREAD_SETUP, type ThreadSetup } from "@t3tools/contracts/omAgentRoles";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";

interface SetupChoiceState {
  readonly byDraft: Readonly<Record<string, ThreadSetup>>;
  readonly lastByProject: Readonly<Record<string, ThreadSetup>>;
}

export const useSetupChoice = create<SetupChoiceState>()(
  persist((): SetupChoiceState => ({ byDraft: {}, lastByProject: {} }), {
    name: "omcode:thread-setup:v1",
    version: 1,
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
    // Drafts come and go; only what a project starts from is worth keeping.
    partialize: (state) => ({ lastByProject: state.lastByProject }),
  }),
);

export function draftSetup(
  state: SetupChoiceState,
  draftId: string,
  projectKey: string | null,
): ThreadSetup {
  return (
    state.byDraft[draftId] ??
    (projectKey === null ? undefined : state.lastByProject[projectKey]) ??
    DEFAULT_THREAD_SETUP
  );
}

export function chooseDraftSetup(draftId: string, setup: ThreadSetup) {
  useSetupChoice.setState((state) => ({ byDraft: { ...state.byDraft, [draftId]: setup } }));
}

/** The draft's setup is sent: the project's next draft starts from it, and the draft is gone. */
export function sentDraftSetup(draftId: string, projectKey: string, setup: ThreadSetup) {
  useSetupChoice.setState((state) => {
    const { [draftId]: _sent, ...byDraft } = state.byDraft;
    return { byDraft, lastByProject: { ...state.lastByProject, [projectKey]: setup } };
  });
}
