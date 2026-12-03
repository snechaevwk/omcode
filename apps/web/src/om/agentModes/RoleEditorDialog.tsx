import { useAtomValue } from "@effect/atom-react";
import {
  type AgentRole,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  RuntimeMode,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "~/modelSelection";
import { getDefaultProviderInstanceModel, providerInstanceEntriesFor } from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";

import { Field } from "./Field";

const ROLE_COLORS = ["#7c6cf2", "#2f9e72", "#d9822b", "#d64545", "#2b8fd9", "#c04fbf", "#8a8f98"];

const RUNTIME_MODE_LABELS: Record<RuntimeMode, string> = {
  "approval-required": msg("Ask before acting"),
  "auto-accept-edits": msg("Accept edits"),
  auto: msg("Auto", { $context: "permission mode" }),
  "full-access": msg("Full access"),
};

export function slugify(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "item";
  let id = base;
  for (let index = 2; taken.has(id); index += 1) id = `${base}-${index}`;
  return id;
}

export function RoleEditorDialog({
  environmentId,
  role,
  isNew,
  takenIds,
  onSave,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly role: AgentRole | null;
  readonly isNew: boolean;
  readonly takenIds: ReadonlySet<string>;
  readonly onSave: (role: AgentRole) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState<AgentRole>(
    () =>
      role ?? {
        id: "",
        name: "",
        description: "",
        color: ROLE_COLORS[4]!,
        instructions: "",
        model: null,
        runtimeMode: null,
      },
  );
  const [saving, setSaving] = useState(false);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const firstEntry = instanceEntries.find((entry) => entry.enabled) ?? instanceEntries[0];
  const selection: ModelSelection | null =
    draft.model ??
    (firstEntry === undefined
      ? null
      : createModelSelection(
          firstEntry.instanceId,
          getDefaultProviderInstanceModel(providers, firstEntry.instanceId) ?? "",
        ));
  const activeInstanceId = selection?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = selection?.model ?? "";
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === activeInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    activeInstanceId,
    activeModel,
  );

  const save = async () => {
    const name = draft.name.trim();
    if (name === "") return;
    setSaving(true);
    const saved = await onSave({ ...draft, name, id: draft.id || slugify(name, takenIds) });
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{isNew ? gt("New role") : gt("Edit role")}</DialogTitle>
          <DialogDescription>
            <T>
              A role is a team member you can put into any mode: what it is told and which model it
              runs.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="flex gap-3">
              <div className="flex-1">
                <Field label={gt("Name")} htmlFor="om-role-name">
                  <Input
                    id="om-role-name"
                    value={draft.name}
                    placeholder={gt("Architect")}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  />
                </Field>
              </div>
              <Field label={gt("Colour")}>
                <div className="flex h-9 items-center gap-1">
                  {ROLE_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      className="size-5 cursor-pointer rounded-full ring-offset-2 ring-offset-background data-[active=true]:ring-2 data-[active=true]:ring-foreground"
                      data-active={draft.color === color}
                      style={{ backgroundColor: color }}
                      onClick={() => setDraft({ ...draft, color })}
                    />
                  ))}
                </div>
              </Field>
            </div>
            <Field label={gt("Description")} htmlFor="om-role-description">
              <Input
                id="om-role-description"
                value={draft.description}
                placeholder={gt("Plans the change and reviews requests")}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </Field>
            <Field label={gt("Model")}>
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={draft.model === null}
                    onCheckedChange={(checked) =>
                      setDraft({ ...draft, model: checked ? null : selection })
                    }
                  />
                  <T>Use the model picked for the thread</T>
                </label>
                {draft.model !== null ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <ProviderModelPicker
                      environmentId={environmentId}
                      disabled={saving}
                      activeInstanceId={activeInstanceId}
                      model={activeModel}
                      lockedProvider={null}
                      instanceEntries={instanceEntries}
                      modelOptionsByInstance={modelOptionsByInstance}
                      isComposerOwned={false}
                      triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                      onInstanceModelChange={(instanceId, model) =>
                        setDraft({ ...draft, model: createModelSelection(instanceId, model) })
                      }
                    />
                    {activeEntry && selection ? (
                      <TraitsPicker
                        provider={activeEntry.driverKind}
                        models={activeEntry.models}
                        model={activeModel}
                        modelOptions={selection.options ?? []}
                        allowPromptInjectedEffort={false}
                        includePlanAgent={selectsPlanAgent(selection.options)}
                        disabled={saving}
                        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                        onModelOptionsChange={(options) =>
                          setDraft({
                            ...draft,
                            model: createModelSelection(activeInstanceId, activeModel, options),
                          })
                        }
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            </Field>
            <Field label={gt("Permissions")}>
              <Select
                value={draft.runtimeMode ?? "thread"}
                onValueChange={(value) =>
                  setDraft({
                    ...draft,
                    runtimeMode:
                      value === "thread" || value === null ? null : (value as RuntimeMode),
                  })
                }
              >
                <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt("Permissions")}>
                  <SelectValue>
                    {(value: string | null) =>
                      value === "thread" || value === null
                        ? gt("Same as the thread")
                        : m(RUNTIME_MODE_LABELS[value as RuntimeMode])
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  <SelectItem hideIndicator value="thread">
                    {gt("Same as the thread")}
                  </SelectItem>
                  {RuntimeMode.literals.map((mode) => (
                    <SelectItem key={mode} hideIndicator value={mode}>
                      {m(RUNTIME_MODE_LABELS[mode])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
            <Field
              label={gt("Instructions")}
              htmlFor="om-role-instructions"
              hint={gt("Prepended to every step this role does")}
            >
              <Textarea
                id="om-role-instructions"
                className="max-h-72 min-h-32 overflow-y-auto"
                value={draft.instructions}
                placeholder={gt("You are the reviewer of a small software team…")}
                onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              <T>
                Read-only roles are asked not to edit files in their instructions; agents are not
                technically stopped from editing.
              </T>
            </p>
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            size="sm"
            disabled={saving || draft.name.trim() === ""}
            onClick={() => void save()}
          >
            <T>Save role</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
