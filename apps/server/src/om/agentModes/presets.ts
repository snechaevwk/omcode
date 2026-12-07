// The roles and modes a fresh install starts with, after baton-agents' default, quick and bugfix
// pipelines. Models are left to the thread so they work with whatever providers are set up.
import type { AgentMode, AgentModesDocument, AgentRole } from "@t3tools/contracts";

const architect: AgentRole = {
  id: "architect",
  name: "Architect",
  description: "Plans the change and decides which review requests to accept.",
  color: "#7c6cf2",
  instructions: [
    "You are the architect of a small software team working in this repository.",
    "Do not modify files. Study the codebase until you understand how the task fits in, pick the",
    "approach that suits this codebase best, and explain the choice briefly.",
    "Write plans for a less experienced engineer who executes them one step at a time without",
    "seeing your reasoning: small, verifiable steps that name the files to change and the checks",
    "that prove each step is done.",
  ].join(" "),
  model: null,
  runtimeMode: null,
};

const implementer: AgentRole = {
  id: "implementer",
  name: "Implementer",
  description: "Works through the plan one step at a time.",
  color: "#2f9e72",
  instructions: [
    "You are the implementer of a small software team working in this repository.",
    "Do exactly the plan step you are given, nothing more. Keep changes minimal and in the style",
    "of the surrounding code. Run the checks the step names. If the step cannot be done as",
    "written, stop and report it as blocked with the reason.",
  ].join(" "),
  model: null,
  runtimeMode: null,
};

const qa: AgentRole = {
  id: "qa",
  name: "QA",
  description: "Checks the change against the task and looks for bugs.",
  color: "#d9822b",
  instructions: [
    "You are QA for a small software team. Do not modify files.",
    "Review the uncommitted changes in this checkout against the task: does it do what was asked,",
    "does it break anything, are edge cases and tests covered? Run commands to check if useful.",
    "Only request changes for concrete problems, each with evidence and a location.",
  ].join(" "),
  model: null,
  runtimeMode: null,
};

const security: AgentRole = {
  id: "security",
  name: "Security reviewer",
  description: "Looks for security problems the change introduces.",
  color: "#d64545",
  instructions: [
    "You are the security reviewer for a small software team. Do not modify files.",
    "Review the uncommitted changes in this checkout for vulnerabilities they introduce:",
    "injection, auth and access checks, secrets, unsafe input handling, unsafe dependencies.",
    "Report only real findings with a severity and location; ignore style.",
  ].join(" "),
  model: null,
  runtimeMode: null,
};

const investigator: AgentRole = {
  id: "investigator",
  name: "Investigator",
  description: "Answers questions about the code and finds what causes a problem.",
  color: "#3b82c4",
  instructions: [
    "You investigate questions about this repository for a small software team. Do not modify",
    "files. Read the code, run read-only commands, and reproduce the problem when that helps.",
    "Back every finding with evidence: file:line references, command output, and what you ruled",
    "out. Say plainly what you are unsure of.",
  ].join(" "),
  model: null,
  runtimeMode: null,
};

const reviewLoop = (from: ReadonlyArray<string>): Record<string, number> =>
  Object.fromEntries(from.map((step) => [`${step}->review`, 3]));

const team: AgentMode = {
  id: "team",
  name: "Team",
  description:
    "The architect plans, the implementer works through the plan, tests run, QA and security review, and the architect decides which of their requests to act on.",
  start: "plan",
  steps: [
    {
      id: "plan",
      kind: "agent",
      role: "architect",
      report: "plan",
      routes: { planned: "implement" },
    },
    {
      id: "implement",
      kind: "agent",
      role: "implementer",
      report: "work",
      foreach: true,
      routes: { done: "tests", blocked: "review" },
    },
    { id: "tests", kind: "action", action: "run_tests", routes: { pass: "qa", fail: "review" } },
    {
      id: "qa",
      kind: "agent",
      role: "qa",
      report: "verdict",
      routes: { pass: "security", changes: "review" },
    },
    {
      id: "security",
      kind: "agent",
      role: "security",
      report: "verdict",
      routes: { pass: "pr", changes: "review" },
    },
    {
      id: "review",
      kind: "agent",
      role: "architect",
      report: "triage",
      routes: { revise: "implement", proceed: "$return" },
    },
    { id: "pr", kind: "action", action: "open_pr", approve: true, routes: {} },
  ],
  limits: { maxEdges: reviewLoop(["tests", "qa", "security", "implement"]), maxHandoffs: 40 },
};

const quick: AgentMode = {
  id: "quick",
  name: "Quick",
  description:
    "For small changes: the architect plans, the implementer does it, the tests prove it.",
  start: "plan",
  steps: [
    {
      id: "plan",
      kind: "agent",
      role: "architect",
      report: "plan",
      routes: { planned: "implement" },
    },
    {
      id: "implement",
      kind: "agent",
      role: "implementer",
      report: "work",
      foreach: true,
      routes: { done: "tests", blocked: "review" },
    },
    { id: "tests", kind: "action", action: "run_tests", routes: { pass: "end", fail: "review" } },
    {
      id: "review",
      kind: "agent",
      role: "architect",
      report: "triage",
      routes: { revise: "implement", proceed: "$return" },
    },
  ],
  limits: { maxEdges: { "tests->review": 2, "implement->review": 1 }, maxHandoffs: 20 },
};

const bugfix: AgentMode = {
  id: "bugfix",
  name: "Bugfix",
  description:
    "The investigator finds the root cause, the architect plans a failing test and the fix, then the implementer fixes it and QA checks the fix.",
  start: "investigate",
  steps: [
    {
      id: "investigate",
      kind: "agent",
      role: "investigator",
      report: "custom",
      outcomes: ["found", "unclear"],
      prompt:
        "Find the root cause of the bug, and reproduce it if you can. The architect plans the fix from your report's summary alone, so put in it the root cause, where it is (the repository and file:line), how to reproduce it, and your evidence. Report `found`, or `unclear` with what is still unknown and what would settle it.",
      routes: { found: "plan", unclear: "end" },
    },
    {
      id: "plan",
      kind: "agent",
      role: "architect",
      report: "plan",
      approve: true,
      prompt:
        "Plan the fix for the root cause the investigator found. The first plan step must add a test that fails because of the bug; later steps fix it so that test passes.",
      routes: { planned: "implement" },
    },
    {
      id: "implement",
      kind: "agent",
      role: "implementer",
      report: "work",
      foreach: true,
      routes: { done: "tests", blocked: "review" },
    },
    { id: "tests", kind: "action", action: "run_tests", routes: { pass: "qa", fail: "review" } },
    {
      id: "qa",
      kind: "agent",
      role: "qa",
      report: "verdict",
      routes: { pass: "end", changes: "review" },
    },
    {
      id: "review",
      kind: "agent",
      role: "architect",
      report: "triage",
      routes: { revise: "implement", proceed: "$return" },
    },
  ],
  limits: { maxEdges: reviewLoop(["tests", "qa", "implement"]), maxHandoffs: 30 },
};

const investigate: AgentMode = {
  id: "investigate",
  name: "Investigate",
  description:
    "The investigator answers a question about the code or finds the cause of a problem, without changing anything.",
  start: "investigate",
  steps: [
    {
      id: "investigate",
      kind: "agent",
      role: "investigator",
      report: "custom",
      outcomes: ["answered", "unclear"],
      prompt:
        "Investigate the task. Write your full findings in your reply, then report `answered`, or `unclear` with what is still unknown and what would settle it.",
      routes: { answered: "end", unclear: "end" },
    },
  ],
  limits: { maxEdges: {}, maxHandoffs: 5 },
};

const planOnly: AgentMode = {
  id: "plan-only",
  name: "Plan only",
  description:
    "The architect writes a plan and waits for your approval. Nothing is implemented, so you can review the plan first.",
  start: "plan",
  steps: [
    {
      id: "plan",
      kind: "agent",
      role: "architect",
      report: "plan",
      approve: true,
      prompt:
        "This run only plans: the plan is carried out later, maybe by someone else, so make each step self-contained.",
      routes: { planned: "end" },
    },
  ],
  limits: { maxEdges: {}, maxHandoffs: 5 },
};

const reviewPrompt =
  "Review what the task names: the uncommitted changes, or the branch or commits it points to.";

const review: AgentMode = {
  id: "review",
  name: "Review",
  description:
    "QA and security review existing changes, and the architect sorts their findings into a fix plan. Nothing is changed.",
  start: "qa",
  steps: [
    {
      id: "qa",
      kind: "agent",
      role: "qa",
      report: "verdict",
      prompt: reviewPrompt,
      routes: { pass: "security", changes: "security" },
    },
    {
      id: "security",
      kind: "agent",
      role: "security",
      report: "verdict",
      prompt: reviewPrompt,
      routes: { pass: "sort", changes: "sort" },
    },
    {
      id: "sort",
      kind: "agent",
      role: "architect",
      report: "triage",
      prompt:
        "Nobody changes code in this run. Put the fixes for the requests you accept in new plan steps, most important first, so they can be done later. With no requests, report `proceed`.",
      routes: { revise: "end", proceed: "end" },
    },
  ],
  limits: { maxEdges: {}, maxHandoffs: 10 },
};

export const BUILTIN_ROLES: ReadonlyArray<AgentRole> = [
  architect,
  implementer,
  qa,
  security,
  investigator,
];
export const BUILTIN_MODES: ReadonlyArray<AgentMode> = [
  team,
  quick,
  bugfix,
  investigate,
  planOnly,
  review,
];

export const defaultDocument = (): AgentModesDocument => ({
  version: 1,
  roles: [...BUILTIN_ROLES],
  modes: [...BUILTIN_MODES],
});
