// The roles a fresh install starts with. Models are left to the thread so they work with whatever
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

const implementer: AgentRole = {
  id: "implementer",
  name: "Implementer",
  description:
    "The model the main agent hands independent parts of a plan to, in threads of their own.",
  color: "#2f9e72",
  kind: "implementer",
  instructions: "",
  model: null,
};

export const BUILTIN_ROLES: ReadonlyArray<AgentRole> = [critic, guard, implementer];

export const defaultDocument = (): AgentRolesDocument => ({
  version: 1,
  roles: [...BUILTIN_ROLES],
});
