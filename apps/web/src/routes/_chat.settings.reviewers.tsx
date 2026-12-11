import { createFileRoute } from "@tanstack/react-router";

import { ReviewersSettings } from "../om/agentRoles/ReviewersSettings";

export const Route = createFileRoute("/_chat/settings/reviewers")({
  component: ReviewersSettings,
});
