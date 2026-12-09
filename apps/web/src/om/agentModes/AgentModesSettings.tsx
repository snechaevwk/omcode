/**
 * Settings → Agent modes (OM Code fork feature): the roles a mode's steps are done by, and the
 * modes themselves, each drawn as its flow. Both live on the server, one document per environment.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentMode, AgentRole, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CopyIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { SettingsPageContainer, SettingsSection } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { FlowDiagram } from "./FlowDiagram";
import { modelLabel } from "./labels";
import { ModeEditorDialog } from "./ModeEditorDialog";
import { RoleEditorDialog, slugify } from "./RoleEditorDialog";
import { agentModes } from "./state";

type Editing =
  | { readonly kind: "role"; readonly role: AgentRole | null }
  | { readonly kind: "mode"; readonly mode: AgentMode | null };

export function AgentModesSettings() {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const primary = usePrimaryEnvironmentId();
  const environmentId: EnvironmentId | null =
    ("environmentId" in scope ? scope.environmentId : null) ?? primary;
  const query = useEnvironmentQuery(
    environmentId === null ? null : agentModes.document({ environmentId, input: {} }),
  );
  const canEdit = useAtomValue(
    agentModes.saveMode.permissionAtom(environmentId ?? ("" as EnvironmentId)),
  );
  const [editing, setEditing] = useState<Editing | null>(null);
  const saveRole = useAtomCommand(agentModes.saveRole, {
    label: "agent role save",
    reportFailure: false,
  });
  const deleteRole = useAtomCommand(agentModes.deleteRole, {
    label: "agent role delete",
    reportFailure: false,
  });
  const saveMode = useAtomCommand(agentModes.saveMode, {
    label: "agent mode save",
    reportFailure: false,
  });
  const deleteMode = useAtomCommand(agentModes.deleteMode, {
    label: "agent mode delete",
    reportFailure: false,
  });
  const resetBuiltins = useAtomCommand(agentModes.resetBuiltins, {
    label: "agent modes reset",
    reportFailure: false,
  });

  const document = query.data;
  if (environmentId === null || document === null) {
    return (
      <SettingsPageContainer>
        <p className="px-4 text-sm text-muted-foreground">
          {query.error ?? gt`Loading agent modes…`}
        </p>
      </SettingsPageContainer>
    );
  }

  const report = (title: string, result: Awaited<ReturnType<typeof saveRole>>) => {
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: failure instanceof Error ? failure.message : String(failure),
        }),
      );
    }
    return false;
  };
  const roleIds = new Set(document.roles.map((role) => role.id));
  const modeIds = new Set(document.modes.map((mode) => mode.id));
  const usersOf = (role: AgentRole) =>
    document.modes.filter((mode) => mode.steps.some((step) => step.role === role.id));

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="agent-modes"
        title={gt`Modes`}
        variant="plain"
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={!canEdit}
            onClick={() => setEditing({ kind: "mode", mode: null })}
          >
            <PlusIcon />
            <T>New mode</T>
          </Button>
        }
      >
        <p className="px-4 pb-1 text-sm text-muted-foreground">
          <T>
            Pick a mode when you start a thread. The mode&apos;s first role works in your thread and
            hands work to the others; you can watch the flow and step in from the thread.
          </T>
        </p>
        <div className="space-y-3 px-1">
          {document.modes.map((mode) => (
            <div key={mode.id} className="rounded-lg border border-border bg-card p-3">
              <div className="mb-2 flex items-start gap-2">
                <button
                  type="button"
                  className="group min-w-0 flex-1 cursor-pointer text-left disabled:cursor-default"
                  disabled={!canEdit}
                  onClick={() => setEditing({ kind: "mode", mode })}
                >
                  <p className="text-sm font-medium group-enabled:group-hover:underline">
                    {mode.name}
                  </p>
                  <p className="text-xs text-muted-foreground">{mode.description}</p>
                </button>
                <ItemMenu
                  disabled={!canEdit}
                  onEdit={() => setEditing({ kind: "mode", mode })}
                  onDuplicate={() =>
                    setEditing({
                      kind: "mode",
                      mode: {
                        ...mode,
                        id: slugify(`${mode.id}-copy`, modeIds),
                        name: gt`${{ name: mode.name }} copy`,
                      },
                    })
                  }
                  onDelete={async () => {
                    const confirmed = await requestConfirmDialog(
                      gt`Delete mode "${{ name: mode.name }}"?`,
                      {
                        variant: "destructive",
                      },
                    );
                    if (confirmed !== true) return;
                    report(
                      gt`Could not delete mode`,
                      await deleteMode({ environmentId, input: { id: mode.id } }),
                    );
                  }}
                />
              </div>
              <FlowDiagram
                environmentId={environmentId}
                mode={mode}
                roles={document.roles}
                size="compact"
              />
            </div>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection
        id="agent-roles"
        title={gt`Roles`}
        variant="plain"
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={!canEdit}
            onClick={() => setEditing({ kind: "role", role: null })}
          >
            <PlusIcon />
            <T>New role</T>
          </Button>
        }
      >
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {document.roles.map((role) => {
            const users = usersOf(role);
            return (
              <li key={role.id} className="flex items-center gap-3 px-3 py-2.5">
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: role.color }}
                />
                <button
                  type="button"
                  className="group min-w-0 flex-1 cursor-pointer text-left disabled:cursor-default"
                  disabled={!canEdit}
                  onClick={() => setEditing({ kind: "role", role })}
                >
                  <p className="truncate text-sm font-medium group-enabled:group-hover:underline">
                    {role.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{role.description}</p>
                </button>
                <span className="hidden max-w-48 truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground sm:inline">
                  {modelLabel(role.model, gt)}
                </span>
                <span className="hidden w-28 text-right text-xs text-muted-foreground sm:inline">
                  {users.length === 0
                    ? gt`Not used`
                    : users.length === 1
                      ? gt`Used by 1 mode`
                      : gt`Used by ${{ count: users.length }} modes`}
                </span>
                <ItemMenu
                  disabled={!canEdit}
                  onEdit={() => setEditing({ kind: "role", role })}
                  onDuplicate={() =>
                    setEditing({
                      kind: "role",
                      role: {
                        ...role,
                        id: slugify(`${role.id}-copy`, roleIds),
                        name: gt`${{ name: role.name }} copy`,
                      },
                    })
                  }
                  deleteDisabled={users.length > 0}
                  onDelete={async () => {
                    const confirmed = await requestConfirmDialog(
                      gt`Delete role "${{ name: role.name }}"?`,
                      {
                        variant: "destructive",
                      },
                    );
                    if (confirmed !== true) return;
                    report(
                      gt`Could not delete role`,
                      await deleteRole({ environmentId, input: { id: role.id } }),
                    );
                  }}
                />
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end pt-1">
          <Button
            size="xs"
            variant="ghost"
            disabled={!canEdit}
            onClick={async () => {
              const confirmed = await requestConfirmDialog(
                gt`Restore the built-in roles and modes?
Your edits to them are replaced. Roles and modes you made stay.`,
              );
              if (confirmed !== true) return;
              report(
                gt`Could not restore built-ins`,
                await resetBuiltins({ environmentId, input: {} }),
              );
            }}
          >
            <RotateCcwIcon />
            <T>Restore built-ins</T>
          </Button>
        </div>
      </SettingsSection>

      {editing?.kind === "role" ? (
        <RoleEditorDialog
          environmentId={environmentId}
          role={editing.role}
          isNew={editing.role === null || !roleIds.has(editing.role.id)}
          takenIds={roleIds}
          onSave={async (role) =>
            report(gt`Could not save role`, await saveRole({ environmentId, input: { role } }))
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
      {editing?.kind === "mode" ? (
        <ModeEditorDialog
          environmentId={environmentId}
          mode={editing.mode}
          isNew={editing.mode === null || !modeIds.has(editing.mode.id)}
          roles={document.roles}
          takenIds={modeIds}
          onSave={async (mode) =>
            report(gt`Could not save mode`, await saveMode({ environmentId, input: { mode } }))
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function ItemMenu({
  disabled,
  deleteDisabled = false,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  readonly disabled: boolean;
  readonly deleteDisabled?: boolean;
  readonly onEdit: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={gt`Actions`} disabled={disabled} />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={onEdit}>
          <PencilIcon />
          <T>Edit</T>
        </MenuItem>
        <MenuItem onClick={onDuplicate}>
          <CopyIcon />
          <T>Duplicate</T>
        </MenuItem>
        <MenuSeparator />
        <MenuItem variant="destructive" disabled={deleteDisabled} onClick={onDelete}>
          <Trash2Icon />
          {deleteDisabled ? <T>Used by a mode</T> : <T>Delete</T>}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
