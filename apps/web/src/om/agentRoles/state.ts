import { createAgentRolesAtoms } from "@t3tools/client-runtime/om-agent-roles";

import { connectionAtomRuntime } from "~/connection/runtime";

/** Agent roles (OM Code fork feature) on every connected environment. */
export const agentRoles = createAgentRolesAtoms(connectionAtomRuntime);
