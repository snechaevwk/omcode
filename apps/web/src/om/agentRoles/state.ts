import { createAgentRolesAtoms } from "@t3tools/client-runtime/om-agent-roles";

import { connectionAtomRuntime } from "~/connection/runtime";

/** Reviewers and thread setup (OM Code fork feature) on every connected environment. */
export const agentRoles = createAgentRolesAtoms(connectionAtomRuntime);
