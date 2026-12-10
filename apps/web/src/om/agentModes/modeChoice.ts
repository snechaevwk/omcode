// Which agent mode a new thread's draft starts in. Null is a solo thread, as before.
import { create } from "zustand";

export const useAgentModeChoice = create<{ readonly byDraft: Readonly<Record<string, string>> }>(
  () => ({
    byDraft: {},
  }),
);

export function chooseAgentMode(draftId: string, modeId: string | null) {
  useAgentModeChoice.setState((state) => {
    const byDraft = { ...state.byDraft };
    if (modeId === null) delete byDraft[draftId];
    else byDraft[draftId] = modeId;
    return { byDraft };
  });
}

export function readAgentModeChoice(draftId: string): string | null {
  return useAgentModeChoice.getState().byDraft[draftId] ?? null;
}
