import { createFileRoute } from "@tanstack/react-router";

import { AgentRolesSettings } from "../om/agentRoles/AgentRolesSettings";

export const Route = createFileRoute("/_chat/settings/agent-roles")({
  component: AgentRolesSettings,
});
