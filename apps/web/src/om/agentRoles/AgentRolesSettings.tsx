/**
 * Settings → Agent roles (OM Code fork feature): the reviewers a thread can pick and the model the
 * main agent hands plan parts to. They live on the server, one document per environment.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { AgentRole, AgentRoleKind, EnvironmentId } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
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
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { modelLabel } from "./labels";
import { RoleEditorDialog, slugify } from "./RoleEditorDialog";
import { agentRoles } from "./state";

const KIND_LABELS: Record<AgentRoleKind, string> = {
  critic: msg("Critic"),
  guard: msg("Release gate"),
  reviewer: msg("Reviewer"),
  implementer: msg("Implementer"),
};

export function AgentRolesSettings() {
  const gt = useGT();
  const m = useMessages();
  const { scope } = useSettingsScope();
  const primary = usePrimaryEnvironmentId();
  const environmentId: EnvironmentId | null =
    ("environmentId" in scope ? scope.environmentId : null) ?? primary;
  const query = useEnvironmentQuery(
    environmentId === null ? null : agentRoles.document({ environmentId, input: {} }),
  );
  const canEdit = useAtomValue(
    agentRoles.saveRole.permissionAtom(environmentId ?? ("" as EnvironmentId)),
  );
  const [editing, setEditing] = useState<{ readonly role: AgentRole | null } | null>(null);
  const saveRole = useAtomCommand(agentRoles.saveRole, {
    label: "agent role save",
    reportFailure: false,
  });
  const deleteRole = useAtomCommand(agentRoles.deleteRole, {
    label: "agent role delete",
    reportFailure: false,
  });
  const resetBuiltins = useAtomCommand(agentRoles.resetBuiltins, {
    label: "agent roles reset",
    reportFailure: false,
  });
  const document = query.data;
  if (environmentId === null || document === null) {
    return (
      <SettingsPageContainer>
        <p className="px-4 text-sm text-muted-foreground">
          {query.error ?? gt`Loading agent roles…`}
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
  return (
    <SettingsPageContainer>
      <SettingsSection
        id="agent-roles"
        title={gt`Agent roles`}
        variant="plain"
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={!canEdit}
            onClick={() => setEditing({ role: null })}
          >
            <PlusIcon />
            <T>New reviewer</T>
          </Button>
        }
      >
        <p className="px-4 pb-1 text-sm text-muted-foreground">
          <T>
            A thread's main agent does the work. Pick reviewers for a thread when you start it, or
            in its details panel later: after a turn that changes files, each checks the work in a
            thread of its own, and the main agent fixes or rejects what blocks. Each role runs the
            model you pick here; a different model family than the main agent catches more.
          </T>
        </p>
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {document.roles.map((role) => (
            <li key={role.id} className="flex items-center gap-3 px-3 py-2.5">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: role.color }}
              />
              <button
                type="button"
                className="group min-w-0 flex-1 cursor-pointer text-left disabled:cursor-default"
                disabled={!canEdit}
                onClick={() => setEditing({ role })}
              >
                <p className="flex items-center gap-2 text-sm font-medium">
                  <span className="group-enabled:group-hover:underline">{role.name}</span>
                  {role.name === m(KIND_LABELS[role.kind]) ? null : (
                    <Badge variant="outline">{m(KIND_LABELS[role.kind])}</Badge>
                  )}
                </p>
                <p className="truncate text-xs text-muted-foreground">{role.description}</p>
              </button>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
                {modelLabel(role.model, gt)}
              </span>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={gt`Actions`}
                      disabled={!canEdit}
                    />
                  }
                >
                  <MoreHorizontalIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={() => setEditing({ role })}>
                    <PencilIcon />
                    <T>Edit</T>
                  </MenuItem>
                  {role.kind === "implementer" ? null : (
                    <MenuItem
                      onClick={() =>
                        setEditing({
                          role: {
                            ...role,
                            kind: "reviewer",
                            id: slugify(`${role.id}-copy`, roleIds),
                            name: gt`${{ name: role.name }} copy`,
                          },
                        })
                      }
                    >
                      <CopyIcon />
                      <T>Duplicate as a reviewer</T>
                    </MenuItem>
                  )}
                  <MenuSeparator />
                  <MenuItem
                    variant="destructive"
                    disabled={role.kind !== "reviewer"}
                    onClick={async () => {
                      const confirmed = await requestConfirmDialog(
                        gt`Delete reviewer "${{ name: role.name }}"?`,
                        { variant: "destructive" },
                      );
                      if (confirmed !== true) return;
                      report(
                        gt`Could not delete the reviewer`,
                        await deleteRole({ environmentId, input: { id: role.id } }),
                      );
                    }}
                  >
                    <Trash2Icon />
                    {role.kind === "reviewer" ? <T>Delete</T> : <T>Built in</T>}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </li>
          ))}
        </ul>
        <div className="flex justify-end pt-1">
          <Button
            size="xs"
            variant="ghost"
            disabled={!canEdit}
            onClick={async () => {
              const confirmed = await requestConfirmDialog(
                gt`Restore the built-in roles?
Your edits to the Critic, Guard and Implementer are replaced. Reviewers you made stay.`,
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

      {editing !== null ? (
        <RoleEditorDialog
          environmentId={environmentId}
          role={editing.role}
          isNew={editing.role === null || !roleIds.has(editing.role.id)}
          takenIds={roleIds}
          onSave={async (role) =>
            report(gt`Could not save the role`, await saveRole({ environmentId, input: { role } }))
          }
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}
