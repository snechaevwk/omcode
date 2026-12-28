// Under a new thread's headline: how the thread will run. Sent with its first message.
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentQuery } from "~/state/query";

import { chooseDraftSetup, draftSetup, useSetupChoice } from "./setupChoice";
import { agentRoles } from "./state";
import { ThreadSetupBar } from "./ThreadSetupBar";

export function DraftSetupBar({
  draftId,
  environmentId,
  projectId,
}: {
  readonly draftId: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
}) {
  const roles = useEnvironmentQuery(agentRoles.document({ environmentId, input: {} })).data?.roles;
  const projectKey = projectId === null ? null : scopedProjectKey({ environmentId, projectId });
  const setup = useSetupChoice((state) => draftSetup(state, draftId, projectKey));
  if (roles === undefined) return null;
  return (
    <ThreadSetupBar
      className="mt-3 justify-center"
      roles={roles}
      setup={setup}
      onChange={(next) => chooseDraftSetup(draftId, next)}
    />
  );
}
