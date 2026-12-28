import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { useGT } from "gt-react";

type Translate = ReturnType<typeof useGT>;

function effortOf(model: ModelSelection): string | null {
  const effort = model.options?.find(
    (option) => option.id === "effort" || option.id === "reasoningEffort",
  );
  return effort === undefined ? null : String(effort.value);
}

/** The model a role runs, as a short chip text. */
export function modelLabel(model: ModelSelection | null, gt: Translate): string {
  if (model === null) return gt`Thread model`;
  const effort = effortOf(model);
  return effort === null ? model.model : `${model.model} · ${effort}`;
}
