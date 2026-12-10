// A mode drawn as its flow: steps as cards, routes as arrows labelled with the outcome that takes
// them. With a run, each step shows where the run is and each loop counts against its limit.
import type {
  AgentMode,
  AgentModeRun,
  AgentModeStep,
  AgentRole,
  EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, CornerUpLeftIcon, HandIcon, RepeatIcon } from "lucide-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { END_ID, type FlowSize, layoutFlow } from "./flowLayout";
import { useModelNames } from "./modelNames";

type StepState = "pending" | "running" | "done" | "waiting" | "failed";

function stepStates(run: AgentModeRun | null): ReadonlyMap<string, StepState> {
  const states = new Map<string, StepState>();
  if (run === null) return states;
  for (const entry of run.history) states.set(entry.step, "done");
  if (run.current !== null) {
    states.set(
      run.current,
      run.status === "waiting"
        ? "waiting"
        : run.status === "failed"
          ? "failed"
          : run.status === "running"
            ? "running"
            : "done",
    );
  }
  return states;
}

const STATE_RING: Record<StepState, string> = {
  pending: "",
  running: "ring-2 ring-primary",
  done: "",
  waiting: "ring-2 ring-warning",
  failed: "ring-2 ring-destructive",
};

export function FlowDiagram({
  environmentId,
  mode,
  roles,
  run = null,
  selectedStep = null,
  onSelectStep,
  size = "regular",
  className,
}: {
  readonly environmentId: EnvironmentId;
  readonly mode: AgentMode;
  readonly roles: ReadonlyArray<AgentRole>;
  readonly run?: AgentModeRun | null;
  readonly selectedStep?: string | null;
  readonly onSelectStep?: (stepId: string) => void;
  readonly size?: FlowSize;
  readonly className?: string;
}) {
  const gt = useGT();
  const modelNames = useModelNames(environmentId);
  const roleOf = (step: AgentModeStep) =>
    step.kind === "agent" ? roles.find((candidate) => candidate.id === step.role) : undefined;
  const layout = layoutFlow(
    mode,
    size,
    mode.steps.some((step) => (roleOf(step)?.model ?? null) !== null),
  );
  const compact = size === "compact";
  const states = stepStates(run);
  return (
    <div className={cn("overflow-x-auto", className)}>
      <div className="relative" style={{ width: layout.width, height: layout.height }}>
        <svg
          className="absolute inset-0 text-muted-foreground/70"
          width={layout.width}
          height={layout.height}
          aria-hidden="true"
        >
          <defs>
            <marker
              id="om-flow-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0 0L8 4L0 8Z" fill="currentColor" />
            </marker>
          </defs>
          {layout.edges.map((edge) => (
            <path
              key={`${edge.from}:${edge.outcome}`}
              d={edge.path}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
              strokeDasharray={edge.success ? undefined : "4 3"}
              markerEnd="url(#om-flow-arrow)"
            />
          ))}
        </svg>
        {layout.edges
          .filter((edge) => !edge.success)
          .map((edge) => {
            const key = `${edge.from}->${edge.to}`;
            const limit = mode.limits.maxEdges[key];
            const count = run?.edges[key];
            return (
              <span
                key={`${edge.from}:${edge.outcome}:label`}
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-sm bg-background px-1 font-mono text-3xs leading-4 text-muted-foreground"
                style={{ left: edge.labelX, top: edge.labelY }}
              >
                {edge.outcome}
                {run !== null && limit !== undefined ? ` ${count ?? 0}/${limit}` : ""}
              </span>
            );
          })}
        {layout.nodes.map((node) => {
          if (node.id === END_ID) {
            return (
              <div
                key={node.id}
                className="absolute flex items-center justify-center"
                style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
              >
                <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {gt`End`}
                </span>
              </div>
            );
          }
          const step = mode.steps.find((candidate) => candidate.id === node.id);
          if (step === undefined) return null;
          const role = roleOf(step);
          const model = role?.model == null ? null : modelNames(role.model);
          const state = states.get(step.id) ?? "pending";
          // A disabled button swallows the hover the model tooltip needs, so a card nobody can
          // click is a plain box.
          const Card = onSelectStep === undefined ? "div" : "button";
          return (
            <Card
              key={node.id}
              {...(onSelectStep === undefined
                ? {}
                : { type: "button" as const, onClick: () => onSelectStep(step.id) })}
              className={cn(
                "absolute flex flex-col justify-center gap-0.5 overflow-hidden rounded-md border border-border bg-card py-1.5 pr-2 pl-3 text-left shadow-xs enabled:cursor-pointer enabled:hover:border-foreground/30",
                STATE_RING[state],
                selectedStep === step.id && "border-primary",
                run !== null && state === "pending" && "opacity-60",
              )}
              style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
            >
              <span
                className="absolute inset-y-0 left-0 w-1"
                style={{ backgroundColor: role?.color ?? "var(--color-muted-foreground)" }}
              />
              <span className="flex items-center gap-1 text-xs font-medium text-foreground">
                <span className="min-w-0 truncate">{stepTitle(step, role, gt, compact)}</span>
                {step.foreach === true ? (
                  <RepeatIcon
                    className="size-3 shrink-0 text-muted-foreground"
                    aria-label={gt`Repeats per plan step`}
                  />
                ) : null}
                {step.approve === true ? (
                  <HandIcon
                    className="size-3 shrink-0 text-muted-foreground"
                    aria-label={gt`Waits for your approval`}
                  />
                ) : null}
                {layout.returns.has(step.id) ? (
                  <CornerUpLeftIcon
                    className="size-3 shrink-0 text-muted-foreground"
                    aria-label={gt`Can return to the sender`}
                  />
                ) : null}
                {state === "done" && run !== null ? (
                  <CheckIcon className="ml-auto size-3 shrink-0 text-success" />
                ) : null}
              </span>
              <span className="truncate font-mono text-3xs text-muted-foreground">
                {step.id}
                {run !== null && (run.visits[step.id] ?? 0) > 1 ? ` · ×${run.visits[step.id]}` : ""}
              </span>
              {model === null ? null : (
                <Tooltip>
                  <TooltipTrigger
                    render={<span className="truncate text-3xs text-foreground/80" />}
                  >
                    {model.name}
                  </TooltipTrigger>
                  <TooltipPopup>{model.full}</TooltipPopup>
                </Tooltip>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

function stepTitle(
  step: AgentModeStep,
  role: AgentRole | undefined,
  gt: ReturnType<typeof useGT>,
  compact: boolean,
) {
  if (step.kind === "action")
    return step.action === "open_pr"
      ? compact
        ? gt`Open PR`
        : gt`Open pull request`
      : gt`Run tests`;
  return role?.name ?? gt`No role`;
}
