// The reviewers a fresh install starts with. Models are left to the thread so they work with whatever
// providers are set up; the Critic catches more on a different model family than the main agent.
import type { AgentRole, AgentRolesDocument } from "@t3tools/contracts";

const critic: AgentRole = {
  id: "critic",
  name: "Critic",
  description: "Checks that the work does what you asked, and tries to break it.",
  color: "#d9822b",
  kind: "critic",
  instructions: "",
  model: null,
};

const guard: AgentRole = {
  id: "guard",
  name: "Guard",
  description:
    "Rates whether the change can go to production: impact, security, verification, docs and fit.",
  color: "#d64545",
  kind: "guard",
  instructions: "",
  model: null,
};

export const BUILTIN_ROLES: ReadonlyArray<AgentRole> = [critic, guard];

export const defaultDocument = (): AgentRolesDocument => ({
  version: 1,
  roles: [...BUILTIN_ROLES],
});
