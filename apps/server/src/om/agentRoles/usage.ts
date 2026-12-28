import type { ThreadUsageSummary } from "@t3tools/contracts/omThreadUsage";

/** Usage of several threads added up; null when none reported any. */
export const sumUsage = (
  usages: ReadonlyArray<ThreadUsageSummary | null>,
): ThreadUsageSummary | null => {
  const reported = usages.filter((usage): usage is ThreadUsageSummary => usage !== null);
  if (reported.length === 0) return null;
  const priced = reported.filter((usage) => usage.estimatedCostUsd !== null);
  return {
    turns: reported.reduce((sum, usage) => sum + usage.turns, 0),
    inputTokens: reported.reduce((sum, usage) => sum + usage.inputTokens, 0),
    cachedInputTokens: reported.reduce((sum, usage) => sum + usage.cachedInputTokens, 0),
    outputTokens: reported.reduce((sum, usage) => sum + usage.outputTokens, 0),
    reasoningTokens: reported.reduce((sum, usage) => sum + usage.reasoningTokens, 0),
    estimatedCostUsd:
      priced.length === 0
        ? null
        : priced.reduce((sum, usage) => sum + (usage.estimatedCostUsd ?? 0), 0),
    unpricedTurns: reported.reduce((sum, usage) => sum + usage.unpricedTurns, 0),
  };
};
