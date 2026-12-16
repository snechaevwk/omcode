// The reviewers a fresh install starts with. Models are left to the thread so they work with whatever
// providers are set up; the Critic catches more on a different model family than the main agent.
import { AgentRole, AgentRolesDocument } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const FINDINGS_GUIDANCE = [
  "A finding is blocking only when you have evidence (file:line, or a command and what it printed) that the request is not met or something is broken. Style, naming and taste never block. Report at most 8 findings, the most important first. No findings is a good result when it is true.",
  "Report `meets` when nothing blocks, otherwise `gaps`.",
].join("\n\n");

const critic: AgentRole = {
  id: "critic",
  name: "Critic",
  description: "Checks the work against your request.",
  color: "#d9822b",
  kind: "critic",
  instructions: [
    "1. Turn the request into a checklist of requirements, and mark each met, partial or missing, with evidence.",
    "2. Look for changes the user did not ask for.",
    "3. Try to break it: run the relevant tests or reproduce the behaviour, and check the main agent's claims.",
    "",
    FINDINGS_GUIDANCE,
  ].join("\n"),
  model: null,
};

const guard: AgentRole = {
  id: "guard",
  name: "Guard",
  description: "Rates whether the change can ship.",
  color: "#d64545",
  kind: "guard",
  instructions: [
    "Rate each area low, medium or high risk, or unknown when you cannot find evidence either way. When two ratings fit, pick the higher. Give the evidence for each.",
    "The evidence in your submitted report goes into the pull request description. Use one short, complete sentence of about 20 words naming the specific fact or check that determines the rating. Put any supporting detail in your reviewer-thread reply.",
    "- production_impact. High: a breaking change to a public API, wire contract, schema, config or CLI, a data migration, or anything hard to roll back. Medium: behaviour users or other services notice, or shared and busy code paths. Low: isolated and additive.",
    "- security. High: untrusted input reaches a sensitive operation unchecked, auth or permissions get weaker, secrets are exposed, or a risky dependency is added. Medium: a new input or permission surface handled the way the code already does it. Low: no new trust boundary.",
    "- verification. High: no evidence it works, or tests fail. Medium: partly covered, or checked only by reading. Low: tests cover the changed behaviour and you saw them pass. Run them.",
    "- docs_clarity. High: behaviour changed and docs or user-facing text are now wrong or silent about it. Medium: code or naming that will confuse the next reader. Low: clear, and the docs match.",
    "- alignment. High: breaks the repository's written rules (AGENTS.md, CLAUDE.md, contributing guides) or duplicates something that already exists. Medium: departs from local conventions. Low: fits.",
    "OM Code turns your ratings into the verdict: any high or unknown holds the change, and any medium ships it with notes.",
  ].join("\n"),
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

// Previous servers reject other document versions and drop unknown fields on save. Keep v1
// additions as-is and mark only full replacements inside the Markdown that survives a rollback.
const REPLACEMENT = "<!-- om-code:replace-default-instructions -->\n";
const presets = { critic, guard };

const storedRole = (role: AgentRole): AgentRole => {
  if (role.kind === "reviewer") return role;
  const defaults = presets[role.kind].instructions;
  if (role.instructions === defaults) return { ...role, instructions: "" };
  const prefix = `${defaults}\n\n`;
  if (role.instructions.startsWith(prefix)) {
    const extra = role.instructions.slice(prefix.length);
    if (extra && extra === extra.trim() && !extra.startsWith(REPLACEMENT)) {
      return { ...role, instructions: extra };
    }
  }
  return { ...role, instructions: REPLACEMENT + role.instructions };
};

const decodeStoredDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ version: Schema.Literals([1, 2]), roles: Schema.Array(Schema.Unknown) }),
  ),
);
const decodeRole = Schema.decodeUnknownOption(AgentRole);
export const decodeDocument = (text: string) =>
  decodeStoredDocument(text).pipe(
    Effect.map((stored): AgentRolesDocument => ({
      version: 1,
      // Ignore obsolete role kinds without losing the user's other reviewers.
      roles: stored.roles.flatMap((value) => {
        const role = Option.getOrNull(decodeRole(value));
        if (role === null) return [];
        if (stored.version === 2 || role.kind === "reviewer") return [role];
        if (role.instructions.startsWith(REPLACEMENT)) {
          return [{ ...role, instructions: role.instructions.slice(REPLACEMENT.length) }];
        }
        const preset = presets[role.kind];
        const extra = role.instructions.trim();
        return [
          {
            ...role,
            instructions: extra ? `${preset.instructions}\n\n${extra}` : preset.instructions,
          },
        ];
      }),
    })),
  );

const encodeStoredDocument = Schema.encodeEffect(Schema.fromJsonString(AgentRolesDocument));
export const encodeDocument = (document: AgentRolesDocument) =>
  encodeStoredDocument({ ...document, roles: document.roles.map(storedRole) });
