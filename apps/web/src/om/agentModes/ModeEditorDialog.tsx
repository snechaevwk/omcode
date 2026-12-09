import {
  AGENT_ROUTE_END,
  AGENT_ROUTE_RETURN,
  type AgentMode,
  type AgentModeStep,
  type AgentReportKind,
  type AgentRole,
  agentStepOutcomes,
  type EnvironmentId,
  validateAgentMode,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { FlaskConicalIcon, Trash2Icon, UserRoundIcon } from "lucide-react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { Field } from "./Field";
import { FlowDiagram } from "./FlowDiagram";
import { REPORT_LABELS } from "./labels";
import { slugify } from "./RoleEditorDialog";

const REPORT_KINDS: ReadonlyArray<AgentReportKind> = [
  "plan",
  "work",
  "verdict",
  "triage",
  "custom",
];

export function ModeEditorDialog({
  environmentId,
  mode,
  isNew,
  roles,
  takenIds,
  onSave,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly mode: AgentMode | null;
  readonly isNew: boolean;
  readonly roles: ReadonlyArray<AgentRole>;
  readonly takenIds: ReadonlySet<string>;
  readonly onSave: (mode: AgentMode) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<AgentMode>(
    () =>
      mode ?? {
        id: "",
        name: "",
        description: "",
        start: "plan",
        steps: [
          {
            id: "plan",
            kind: "agent",
            role: roles[0]?.id,
            report: "plan",
            routes: { planned: AGENT_ROUTE_END },
          },
        ],
        limits: { maxEdges: {}, maxHandoffs: 30 },
      },
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const cards = useRef(new Map<string, HTMLElement>());
  const problems = validateAgentMode({ ...draft, name: draft.name || "x" }, roles);
  const nameMissing = draft.name.trim() === "";

  const setStep = (id: string, change: (step: AgentModeStep) => AgentModeStep) =>
    setDraft((current) => ({
      ...current,
      steps: current.steps.map((step) => (step.id === id ? change(step) : step)),
    }));

  const renameStep = (from: string, raw: string) => {
    const to = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .slice(0, 48);
    if (to === "" || to === from || draft.steps.some((step) => step.id === to)) return;
    setDraft((current) => ({
      ...current,
      start: current.start === from ? to : current.start,
      steps: current.steps.map((step) => ({
        ...step,
        id: step.id === from ? to : step.id,
        routes: Object.fromEntries(
          Object.entries(step.routes).map(([outcome, target]) => [
            outcome,
            target === from ? to : target,
          ]),
        ),
      })),
      limits: {
        ...current.limits,
        maxEdges: Object.fromEntries(
          Object.entries(current.limits.maxEdges).map(([edge, limit]) => [
            edge
              .split("->")
              .map((part) => (part === from ? to : part))
              .join("->"),
            limit,
          ]),
        ),
      },
    }));
  };

  const addStep = (kind: "agent" | "run_tests" | "open_pr") => {
    const taken = new Set(draft.steps.map((step) => step.id));
    const id = slugify(kind === "agent" ? "step" : kind === "run_tests" ? "tests" : "pr", taken);
    const step: AgentModeStep =
      kind === "agent"
        ? { id, kind: "agent", role: roles[0]?.id, report: "work", routes: {} }
        : kind === "run_tests"
          ? { id, kind: "action", action: "run_tests", routes: {} }
          : { id, kind: "action", action: "open_pr", routes: {} };
    setDraft((current) => ({ ...current, steps: [...current.steps, step] }));
    setSelected(id);
  };

  const removeStep = (id: string) =>
    setDraft((current) => ({
      ...current,
      steps: current.steps
        .filter((step) => step.id !== id)
        .map((step) => ({
          ...step,
          routes: Object.fromEntries(
            Object.entries(step.routes).map(([outcome, target]) => [
              outcome,
              target === id ? AGENT_ROUTE_END : target,
            ]),
          ),
        })),
    }));

  const save = async () => {
    const name = draft.name.trim();
    if (name === "" || problems.length > 0) return;
    setSaving(true);
    // Routes of outcomes a step no longer has, and limits of edges no route takes, go.
    const steps = draft.steps.map((step) => ({
      ...step,
      routes: Object.fromEntries(
        agentStepOutcomes(step).map((outcome) => [
          outcome,
          step.routes[outcome] ?? AGENT_ROUTE_END,
        ]),
      ),
    }));
    const edges = new Set(
      steps.flatMap((step) => Object.values(step.routes).map((target) => `${step.id}->${target}`)),
    );
    const saved = await onSave({
      ...draft,
      name,
      id: draft.id || slugify(name, takenIds),
      steps,
      limits: {
        ...draft.limits,
        maxEdges: Object.fromEntries(
          Object.entries(draft.limits.maxEdges).filter(([edge]) => edges.has(edge)),
        ),
      },
    });
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>{isNew ? gt`New mode` : gt`Edit mode`}</DialogTitle>
          <DialogDescription>
            <T>
              Each step is done by a role or by a built-in action. What a step reports picks the
              next step. The first role works in your thread; the others get threads of their own on
              the same checkout.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
              <Field label={gt`Name`} htmlFor="om-mode-name">
                <Input
                  id="om-mode-name"
                  value={draft.name}
                  placeholder={gt`Team`}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </Field>
              <Field label={gt`Description`} htmlFor="om-mode-description">
                <Input
                  id="om-mode-description"
                  value={draft.description}
                  placeholder={gt`Plan, implement, test, review`}
                  onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                />
              </Field>
            </div>

            <div className="rounded-lg border border-border bg-muted/30 p-2">
              <FlowDiagram
                environmentId={environmentId}
                mode={draft}
                roles={roles}
                selectedStep={selected}
                onSelectStep={(id) => {
                  setSelected(id);
                  cards.current.get(id)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                }}
              />
            </div>

            <div className="flex flex-wrap items-end gap-3">
              <Field label={gt`Starts with`}>
                <StepSelect
                  value={draft.start}
                  steps={draft.steps.filter((step) => step.kind === "agent")}
                  onChange={(start) => setDraft({ ...draft, start })}
                  ariaLabel={gt`Start step`}
                />
              </Field>
              <Field label={gt`Max handoffs`} hint={gt`whole run`}>
                <Input
                  type="number"
                  min={1}
                  className="w-24"
                  value={draft.limits.maxHandoffs}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      limits: {
                        ...draft.limits,
                        maxHandoffs: Math.max(1, Number(event.target.value) || 1),
                      },
                    })
                  }
                />
              </Field>
            </div>

            <div className="space-y-2">
              {draft.steps.map((step) => (
                <StepCard
                  key={step.id}
                  ref={(element) => {
                    if (element === null) cards.current.delete(step.id);
                    else cards.current.set(step.id, element);
                  }}
                  step={step}
                  mode={draft}
                  roles={roles}
                  selected={selected === step.id}
                  problems={problems
                    .filter((problem) => problem.step === step.id)
                    .map((problem) => problem.message)}
                  onFocus={() => setSelected(step.id)}
                  onChange={(change) => setStep(step.id, change)}
                  onRename={(to) => renameStep(step.id, to)}
                  onRemove={() => removeStep(step.id)}
                  onLimit={(edge, limit) =>
                    setDraft((current) => {
                      const maxEdges = { ...current.limits.maxEdges };
                      if (limit === null) delete maxEdges[edge];
                      else maxEdges[edge] = limit;
                      return { ...current, limits: { ...current.limits, maxEdges } };
                    })
                  }
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => addStep("agent")}>
                <UserRoundIcon />
                <T>Add role step</T>
              </Button>
              <Button variant="outline" size="sm" onClick={() => addStep("run_tests")}>
                <FlaskConicalIcon />
                <T>Add tests</T>
              </Button>
              <Button variant="outline" size="sm" onClick={() => addStep("open_pr")}>
                <PullRequestGlyph.pullRequest />
                <T>Add pull request</T>
              </Button>
            </div>
            {problems.some((problem) => problem.step === undefined) ? (
              <ul className="space-y-0.5 text-xs text-destructive">
                {problems
                  .filter((problem) => problem.step === undefined)
                  .map((problem) => (
                    <li key={problem.message}>{problem.message}</li>
                  ))}
              </ul>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <span className="mr-auto self-center text-xs text-muted-foreground">
            {problems.length > 0
              ? gt`Fix ${{ count: problems.length }} problems to save`
              : nameMissing
                ? gt`Give the mode a name to save`
                : null}
          </span>
          <DialogClose render={<Button variant="outline" size="sm" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            size="sm"
            disabled={saving || problems.length > 0 || nameMissing}
            onClick={() => void save()}
          >
            <T>Save mode</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function StepSelect({
  value,
  steps,
  onChange,
  ariaLabel,
  extra = [],
}: {
  readonly value: string;
  readonly steps: ReadonlyArray<AgentModeStep>;
  readonly onChange: (value: string) => void;
  readonly ariaLabel: string;
  readonly extra?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
}) {
  const options = [...steps.map((step) => ({ value: step.id, label: step.id })), ...extra];
  return (
    <Select value={value} onValueChange={(next) => (next === null ? undefined : onChange(next))}>
      <SelectTrigger size="sm" className="w-36" aria-label={ariaLabel}>
        <SelectValue>
          {(current: string | null) =>
            options.find((option) => option.value === current)?.label ?? ariaLabel
          }
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} hideIndicator value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function StepCard({
  ref,
  step,
  mode,
  roles,
  selected,
  problems,
  onFocus,
  onChange,
  onRename,
  onRemove,
  onLimit,
}: {
  readonly ref: (element: HTMLElement | null) => void;
  readonly step: AgentModeStep;
  readonly mode: AgentMode;
  readonly roles: ReadonlyArray<AgentRole>;
  readonly selected: boolean;
  readonly problems: ReadonlyArray<string>;
  readonly onFocus: () => void;
  readonly onChange: (change: (step: AgentModeStep) => AgentModeStep) => void;
  readonly onRename: (to: string) => void;
  readonly onRemove: () => void;
  readonly onLimit: (edge: string, limit: number | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [idText, setIdText] = useState(step.id);
  const role = roles.find((candidate) => candidate.id === step.role);
  const outcomes = agentStepOutcomes(step);
  const targets = mode.steps.filter(
    (candidate) => candidate.id !== step.id || step.foreach !== true,
  );
  const routeExtras = [
    { value: AGENT_ROUTE_END, label: gt`End` },
    ...(step.report === "triage" ? [{ value: AGENT_ROUTE_RETURN, label: gt`Back to sender` }] : []),
  ];
  return (
    <section
      ref={ref}
      onFocusCapture={onFocus}
      className={cn(
        "relative space-y-3 rounded-lg border bg-card p-3 pl-4",
        selected ? "border-primary" : "border-border",
      )}
    >
      <span
        className="absolute inset-y-0 left-0 w-1 rounded-l-lg"
        style={{
          backgroundColor:
            step.kind === "agent"
              ? (role?.color ?? "transparent")
              : "var(--color-muted-foreground)",
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label={gt`Step id`}
          size="compact"
          className="w-32"
          value={idText}
          onChange={(event) => setIdText(event.target.value)}
          onBlur={() => {
            onRename(idText);
            setIdText(step.id);
          }}
        />
        {step.kind === "agent" ? (
          <>
            <Select
              value={step.role ?? null}
              onValueChange={(value) =>
                onChange((current) => ({ ...current, role: value ?? undefined }))
              }
            >
              <SelectTrigger size="sm" className="w-44" aria-label={gt`Role`}>
                <SelectValue>
                  {(value: string | null) =>
                    roles.find((entry) => entry.id === value)?.name ?? gt`Pick a role`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {roles.map((entry) => (
                  <SelectItem key={entry.id} hideIndicator value={entry.id}>
                    {entry.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Select
              value={step.report ?? null}
              onValueChange={(value) =>
                onChange((current) => ({
                  ...current,
                  report: (value ?? undefined) as AgentReportKind | undefined,
                }))
              }
            >
              <SelectTrigger size="sm" className="w-56" aria-label={gt`Reports`}>
                <SelectValue>
                  {(value: AgentReportKind | null) =>
                    value === null ? gt`Reports…` : m(REPORT_LABELS[value])
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {REPORT_KINDS.map((kind) => (
                  <SelectItem key={kind} hideIndicator value={kind}>
                    {m(REPORT_LABELS[kind])}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </>
        ) : (
          <span className="text-sm font-medium">
            {step.action === "open_pr" ? gt`Open pull request` : gt`Run tests`}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label={gt`Remove step`}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </div>

      {step.report === "custom" ? (
        <Input
          aria-label={gt`Outcomes`}
          size="compact"
          placeholder={gt`Outcomes, comma separated: updated, not-needed`}
          defaultValue={(step.outcomes ?? []).join(", ")}
          onBlur={(event) =>
            onChange((current) => ({
              ...current,
              outcomes: event.target.value
                .split(",")
                .map((outcome) =>
                  outcome
                    .trim()
                    .toLowerCase()
                    .replace(/[^a-z0-9-]/g, "-"),
                )
                .filter((outcome) => outcome !== ""),
            }))
          }
        />
      ) : null}

      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {step.kind === "agent" ? (
          <label className="flex items-center gap-2">
            <Switch
              checked={step.foreach === true}
              onCheckedChange={(checked) =>
                onChange((current) => ({ ...current, foreach: checked ? true : undefined }))
              }
            />
            <T>Repeat for each plan step</T>
          </label>
        ) : null}
        <label className="flex items-center gap-2">
          <Switch
            checked={step.approve === true}
            onCheckedChange={(checked) =>
              onChange((current) => ({ ...current, approve: checked ? true : undefined }))
            }
          />
          {step.action === "open_pr" ? (
            <T>Ask me before opening it</T>
          ) : (
            <T>Wait for my approval after it</T>
          )}
        </label>
      </div>

      {outcomes.length > 0 ? (
        <div className="space-y-1.5">
          {outcomes.map((outcome, index) => {
            const target = step.routes[outcome] ?? "";
            const edge = `${step.id}->${target}`;
            const loops = index > 0 && mode.steps.some((candidate) => candidate.id === target);
            return (
              <div key={outcome} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="w-24 font-mono text-xs text-muted-foreground">{outcome}</span>
                <span className="text-muted-foreground">→</span>
                <StepSelect
                  value={target}
                  steps={targets}
                  extra={routeExtras}
                  ariaLabel={gt`Where ${{ outcome }} goes`}
                  onChange={(next) =>
                    onChange((current) => ({
                      ...current,
                      routes: { ...current.routes, [outcome]: next },
                    }))
                  }
                />
                {loops ? (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <T>at most</T>
                    <Input
                      type="number"
                      min={1}
                      size="compact"
                      className="w-16"
                      value={mode.limits.maxEdges[edge] ?? ""}
                      placeholder="∞"
                      onChange={(event) =>
                        onLimit(
                          edge,
                          event.target.value === ""
                            ? null
                            : Math.max(1, Number(event.target.value) || 1),
                        )
                      }
                    />
                    <T>times</T>
                  </label>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {step.kind === "agent" ? (
        <Textarea
          aria-label={gt`Extra instructions for this step`}
          size="sm"
          placeholder={gt`Extra instructions for this step (optional)`}
          value={step.prompt ?? ""}
          onChange={(event) =>
            onChange((current) => ({
              ...current,
              prompt: event.target.value === "" ? undefined : event.target.value,
            }))
          }
        />
      ) : step.action === "run_tests" ? (
        <Input
          aria-label={gt`Test command`}
          size="compact"
          placeholder={gt`Test command (default: the one the plan names)`}
          value={step.command ?? ""}
          onChange={(event) =>
            onChange((current) => ({
              ...current,
              command: event.target.value === "" ? undefined : event.target.value,
            }))
          }
        />
      ) : null}

      {problems.length > 0 ? (
        <ul className="space-y-0.5 text-xs text-destructive">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
