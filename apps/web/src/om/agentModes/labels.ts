import type { AgentReportKind, ModelSelection } from "@t3tools/contracts";
import { msg, type useGT } from "gt-react";

type Translate = ReturnType<typeof useGT>;

/** The model a role runs, as a short chip text. */
export function modelLabel(model: ModelSelection | null, gt: Translate): string {
  if (model === null) return gt`Thread model`;
  const effort = model.options?.find(
    (option) => option.id === "effort" || option.id === "reasoningEffort",
  );
  return effort === undefined ? model.model : `${model.model} · ${String(effort.value)}`;
}

export const REPORT_LABELS: Record<AgentReportKind, string> = {
  plan: msg("Plan"),
  work: msg("Work done / blocked"),
  verdict: msg("Verdict: pass / changes"),
  triage: msg("Triage: revise / proceed"),
  custom: msg("Custom outcomes"),
};
