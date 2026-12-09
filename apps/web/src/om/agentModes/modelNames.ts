import { useAtomValue } from "@effect/atom-react";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";

import { effortOf } from "./labels";

/** A role's model by its short name, and as provider / model for a tooltip. */
export function useModelNames(environmentId: EnvironmentId) {
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  return (selection: ModelSelection) => {
    const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
    const model = entry?.models.find((candidate) => candidate.slug === selection.model);
    const effort = effortOf(selection);
    return {
      name:
        (model === undefined ? undefined : resolveModelShortName(model, entry?.driverKind)) ??
        model?.name ??
        selection.model,
      full: `${entry?.displayName ?? selection.instanceId} / ${model?.name ?? selection.model}${effort === null ? "" : ` · ${effort}`}`,
    };
  };
}
