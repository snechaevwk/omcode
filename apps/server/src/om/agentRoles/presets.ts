// The reviewers a fresh install starts with. Models are left to the thread so they work with whatever
// providers are set up; the Critic catches more on a different model family than the main agent.
import type { AgentRole, AgentRolesDocument } from "@t3tools/contracts";

const critic: AgentRole = {
  id: "critic",
  name: "Critic",
  description: "Checks the work against your request.",
  color: "#d9822b",
  kind: "critic",
  instructions: "",
  model: null,
};

const guard: AgentRole = {
  id: "guard",
  name: "Guard",
  description: "Rates whether the change can ship.",
  color: "#d64545",
  kind: "guard",
  instructions: "",
  model: null,
};

// A plain reviewer, so users can delete it; Restore built-ins brings it back.
const performance: AgentRole = {
  id: "performance",
  name: "Performance",
  description: "Checks for slow code and queries.",
  color: "#2b8fd9",
  kind: "reviewer",
  instructions:
    "Look for N+1 queries, missing indexes, needless work in loops and hot paths, unbounded memory or payloads, and blocking calls on request paths. Ignore code that runs once.",
  model: null,
};

export const BUILTIN_ROLES: ReadonlyArray<AgentRole> = [critic, guard, performance];

export const defaultDocument = (): AgentRolesDocument => ({
  version: 1,
  roles: [...BUILTIN_ROLES],
});
