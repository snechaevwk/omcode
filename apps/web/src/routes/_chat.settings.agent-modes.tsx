import { createFileRoute } from "@tanstack/react-router";

import { AgentModesSettings } from "../om/agentModes/AgentModesSettings";

export const Route = createFileRoute("/_chat/settings/agent-modes")({
  component: AgentModesSettings,
});
