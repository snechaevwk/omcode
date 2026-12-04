import { createAgentModesAtoms } from "@t3tools/client-runtime/om-agent-modes";

import { connectionAtomRuntime } from "~/connection/runtime";

/** Agent modes (OM Code fork feature) on every connected environment. */
export const agentModes = createAgentModesAtoms(connectionAtomRuntime);
