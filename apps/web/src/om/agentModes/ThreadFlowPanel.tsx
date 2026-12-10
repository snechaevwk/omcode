// Above the composer of a thread that runs an agent mode: where the run is, what each role
// reported, and the buttons for a run that waits for you.
import { useNavigate } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  formatEstimatedCost,
  formatThreadUsageInline,
  threadUsageTotalTokens,
} from "@t3tools/client-runtime/om-thread-usage";
import { formatTokens } from "@t3tools/shared/usageFormat";
import {
  type AgentModeRun,
  type AgentModeRunEntry,
  type AgentModeStep,
  agentStepOutcomes,
  type AgentModesRunUsage,
  EMPTY_AGENT_MODE_RUN_COUNTERS,
  type AgentModesControlInput,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, UsersRoundIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { FlowDiagram } from "./FlowDiagram";
import { chooseFollowUp, useFollowUpChoiceFor } from "./followUp";
import { RunElapsed } from "./RunElapsed";
import { agentModes } from "./state";

const STATUS_CLASS: Record<AgentModeRun["status"], string> = {
  running: "text-primary",
  waiting: "text-warning",
  completed: "text-success",
  failed: "text-destructive",
  cancelled: "text-muted-foreground",
};

export function ThreadFlowPanel({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
}) {
  const run =
    useEnvironmentQuery(agentModes.run({ environmentId, input: { runId: threadId } })).data?.run ??
    null;
  if (run === null) return null;
  return <RunPanel key={run.runId} environmentId={environmentId} run={run} />;
}

function RunPanel({
  environmentId,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: AgentModeRun;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(true);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<number | null>(null);
  const followUp = useFollowUpChoiceFor(run.runId, run.status);
  const usage = useEnvironmentQuery(
    agentModes.runUsage({ environmentId, input: { runId: run.runId } }),
  ).data;
  const control = useAtomCommand(agentModes.control, {
    label: "agent mode control",
    reportFailure: false,
  });
  const step = run.mode.steps.find((candidate) => candidate.id === run.current);
  const role = run.roles.find((candidate) => candidate.id === step?.role);
  const statusText: Record<AgentModeRun["status"], string> = {
    running: gt`Running`,
    waiting:
      run.waiting === "approval"
        ? gt`Waiting for your approval`
        : run.waiting === "blocker"
          ? gt`Blocked: needs you`
          : gt`Stopped at a limit`,
    completed: gt`Finished`,
    failed: gt`Failed`,
    cancelled: gt`Aborted`,
  };
  const act = async (action: AgentModesControlInput["action"]) => {
    setBusy(true);
    const result = await control({
      environmentId,
      input: {
        runId: run.runId,
        action,
        ...(action === "redo" && note.trim() !== "" ? { note: note.trim() } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setNote("");
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update the run`,
          description: failure instanceof Error ? failure.message : String(failure),
        }),
      );
    }
  };
  const openThread = (threadId: string) =>
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
  const active = run.status === "running" || run.status === "waiting";
  return (
    <div className="mb-2 rounded-xl border border-border bg-card/95 text-sm shadow-xs backdrop-blur">
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        {expanded ? (
          <ChevronDownIcon className="size-4" />
        ) : (
          <ChevronRightIcon className="size-4" />
        )}
        <UsersRoundIcon className="size-4 text-muted-foreground" />
        <span className="font-medium">{run.mode.name}</span>
        {step !== undefined && active ? (
          <span className="min-w-0 truncate text-muted-foreground">
            · {step.id}
            {role !== undefined ? ` (${role.name})` : ""}
          </span>
        ) : null}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          {usage?.total ? `${formatThreadUsageInline(usage.total)} · ` : null}
          <RunElapsed environmentId={environmentId} run={run} />
        </span>
        <span className={cn("shrink-0 text-xs font-medium", STATUS_CLASS[run.status])}>
          {statusText[run.status]}
        </span>
      </button>
      {expanded ? (
        // Capped, so a long report scrolls here and the thread above stays in view.
        <div className="max-h-[45dvh] space-y-3 overflow-y-auto overscroll-contain border-t border-border px-3 pt-2 pb-3">
          <FlowDiagram
            environmentId={environmentId}
            mode={run.mode}
            roles={run.roles}
            run={run}
            size="compact"
            selectedStep={shown === null ? null : (run.history[shown]?.step ?? null)}
            onSelectStep={(stepId) => {
              const latest = run.history.findLastIndex((entry) => entry.step === stepId);
              setShown(latest === -1 ? null : latest);
            }}
          />
          {run.detail !== null && run.status !== "running" ? (
            <p
              className={
                run.waiting === "blocker" ? "text-warning-foreground" : "text-muted-foreground"
              }
            >
              {run.detail}
            </p>
          ) : null}
          <RunStats environmentId={environmentId} run={run} usage={usage} />
          {run.plan !== null && run.plan.steps.length > 0 ? (
            <div className="space-y-1">
              <SectionTitle>
                <T>Plan</T>
              </SectionTitle>
              {run.plan.checkouts !== undefined && run.plan.checkouts.length > 0 ? (
                <p className="text-muted-foreground">
                  <T>Works in</T>{" "}
                  {run.plan.checkouts.map((checkout, index) => (
                    <span key={checkout.path}>
                      {index > 0 ? ", " : null}
                      <span className="font-mono text-foreground">
                        {checkoutName(checkout.path)}
                      </span>
                    </span>
                  ))}
                </p>
              ) : null}
              <ul className="space-y-0.5">
                {run.plan.steps.map((planStep) => (
                  <li key={planStep.id} className="flex gap-2">
                    <span
                      className={cn(
                        "w-16 shrink-0 font-mono text-xs leading-5",
                        planStep.status === "done"
                          ? "text-success"
                          : planStep.status === "blocked"
                            ? "text-destructive"
                            : "text-muted-foreground",
                      )}
                    >
                      {planStep.status}
                    </span>
                    <span className="min-w-0 truncate">
                      {planStep.id}: {planStep.title}
                      {planStep.checkout !== undefined && (run.plan?.checkouts?.length ?? 0) > 1 ? (
                        <span className="text-muted-foreground">
                          {" "}
                          · {checkoutName(planStep.checkout)}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {run.history.length > 0 ? (
            <div className="space-y-1">
              <SectionTitle>
                <T>Handoffs</T>
                <span className="ml-2 font-normal text-muted-foreground">
                  <T>Click a step or a row to see what it reported.</T>
                </span>
              </SectionTitle>
              <ul className="space-y-0.5">
                {run.history.map((entry, index) => (
                  <HandoffRow
                    key={`${entry.at}:${entry.step}`}
                    entry={entry}
                    step={run.mode.steps.find((candidate) => candidate.id === entry.step)}
                    open={shown === index}
                    onToggle={() => setShown(shown === index ? null : index)}
                    onOpenThread={
                      entry.threadId !== null && entry.threadId !== run.runId
                        ? () => openThread(entry.threadId!)
                        : undefined
                    }
                  />
                ))}
              </ul>
            </div>
          ) : null}
          {active ? (
            <div className="flex flex-wrap items-center gap-2">
              {run.waiting === "approval" ? (
                <>
                  <Button size="xs" disabled={busy} onClick={() => void act("approve")}>
                    <T>Approve</T>
                  </Button>
                  <Input
                    size="compact"
                    className="min-w-40 flex-1"
                    placeholder={gt`What should change? (for Redo)`}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void act("redo")}
                  >
                    <T>Redo</T>
                  </Button>
                </>
              ) : run.waiting === "blocker" ? (
                <>
                  <Input
                    size="compact"
                    className="min-w-40 flex-1"
                    placeholder={gt`Your answer to the blocker`}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                  <Button
                    size="xs"
                    disabled={busy || note.trim() === ""}
                    onClick={() => void act("redo")}
                  >
                    <T>Answer and redo</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void act("approve")}
                  >
                    <T>Continue anyway</T>
                  </Button>
                </>
              ) : run.waiting === "limit" ? (
                <Button size="xs" disabled={busy} onClick={() => void act("continue")}>
                  <T>Continue anyway</T>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost-destructive"
                className="ml-auto"
                disabled={busy}
                onClick={() => void act("abort")}
              >
                <T>Abort run</T>
              </Button>
            </div>
          ) : run.status === "failed" ? (
            <Button size="xs" disabled={busy} onClick={() => void act("continue")}>
              <T>Retry step</T>
            </Button>
          ) : null}
        </div>
      ) : null}
      {followUp !== null ? (
        // Outside the collapsible part: it decides where the composer's next message goes.
        <label className="flex cursor-pointer items-center gap-2 border-t border-border px-3 py-2 text-muted-foreground">
          <Switch
            size="sm"
            checked={followUp}
            onCheckedChange={(checked) => chooseFollowUp(run.runId, checked)}
          />
          {followUp
            ? gt`Your next message runs ${{ mode: run.mode.name }} again, from its first step`
            : gt`Your next message goes to this thread only`}
        </label>
      ) : null}
    </div>
  );
}

const checkoutName = (path: string) => path.split(/[\\/]/).findLast((part) => part !== "") ?? path;

function SectionTitle({ children }: { readonly children: ReactNode }) {
  return <p className="font-semibold text-foreground">{children}</p>;
}

/** Colours an outcome like the plan does: success, sent back, or a decision. */
function outcomeClass(step: AgentModeStep | undefined, outcome: string): string {
  if (step === undefined) return "text-muted-foreground";
  const outcomes = agentStepOutcomes(step);
  // A pull request step reports how its turn ended.
  if (outcomes.length === 0) return outcome === "completed" ? "text-success" : "text-destructive";
  if (outcome === outcomes[0]) return "text-success";
  return step.report === "triage" ? "text-primary" : "text-destructive";
}

function HandoffRow({
  entry,
  step,
  open,
  onToggle,
  onOpenThread,
}: {
  readonly entry: AgentModeRunEntry;
  readonly step: AgentModeStep | undefined;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onOpenThread: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <li className={cn("rounded-sm", open && "bg-muted/60")}>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full cursor-pointer gap-2 px-1 py-0.5 text-left hover:bg-muted/60"
        onClick={onToggle}
      >
        <span className="w-24 shrink-0 truncate font-mono text-xs leading-5 text-muted-foreground">
          {entry.step}
        </span>
        <span
          className={cn(
            "w-20 shrink-0 font-mono text-xs leading-5",
            outcomeClass(step, entry.outcome),
          )}
        >
          {entry.outcome}
        </span>
        <span className={cn("min-w-0 flex-1 text-muted-foreground", !open && "truncate")}>
          {open ? entry.by : entry.summary}
        </span>
        {open ? null : <span className="shrink-0 text-muted-foreground">{entry.by}</span>}
      </button>
      {open ? (
        <div className="space-y-2 px-1 pt-1 pb-2">
          <p className="whitespace-pre-wrap text-foreground">{entry.summary}</p>
          {entry.details === undefined ? null : (
            <pre className="rounded-sm bg-background p-2 font-mono text-xs whitespace-pre-wrap text-muted-foreground">
              {entry.details}
            </pre>
          )}
          {onOpenThread === undefined ? null : (
            <button
              type="button"
              className="cursor-pointer text-primary underline-offset-2 hover:underline"
              onClick={onOpenThread}
            >
              {gt`Open the ${{ role: entry.by }} thread`}
            </button>
          )}
        </div>
      ) : null}
    </li>
  );
}

/** Tokens, time, and how often the run went round again. */
function RunStats({
  environmentId,
  run,
  usage,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: AgentModeRun;
  readonly usage: AgentModesRunUsage | null;
}) {
  const gt = useGT();
  const counters = run.counters ?? EMPTY_AGENT_MODE_RUN_COUNTERS;
  const cycles = Object.entries(counters.cycles).toSorted(([, left], [, right]) => right - left);
  const cycleTotal = cycles.reduce((sum, [, count]) => sum + count, 0);
  const retries = counters.reportRetries + counters.stepRetries;
  const active = run.status === "running" || run.status === "waiting";
  const total = usage?.total ?? null;
  const cost = total === null ? null : formatEstimatedCost(total);
  return (
    <div className="space-y-1.5">
      <SectionTitle>{gt`Stats`}</SectionTitle>
      <div className="space-y-1.5 text-xs">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
          <Stat label={gt`Tokens`}>
            {total === null
              ? "–"
              : `${formatTokens(threadUsageTotalTokens(total))}${cost === null ? "" : ` ${cost}`}`}
          </Stat>
          <Stat label={active ? gt`Running for` : gt`Took`}>
            <RunElapsed environmentId={environmentId} run={run} />
          </Stat>
          <Stat label={gt`Steps run`}>{String(run.history.length)}</Stat>
          <Stat label={gt`Cycles`}>{String(cycleTotal)}</Stat>
          <Stat label={gt`Retries`}>{String(retries)}</Stat>
          <Stat label={gt`Redos`}>{String(counters.redos)}</Stat>
          <Stat label={gt`Limit overrides`}>{String(counters.limitOverrides)}</Stat>
        </dl>
        {total !== null ? (
          <p className="text-muted-foreground">
            {gt`In ${{ input: formatTokens(total.inputTokens) }} · out ${{ output: formatTokens(total.outputTokens) }} tokens`}
          </p>
        ) : null}
        {cycleTotal > 0 ? (
          <p className="text-muted-foreground">
            {gt`Sent back: ${{
              cycles: cycles
                .map(([edge, count]) => `${edge.replace("->", " → ")} ×${count}`)
                .join(", "),
            }}`}
          </p>
        ) : null}
        {retries > 0 ? (
          <p className="text-muted-foreground">
            {gt`Retries: ${{ reports: counters.reportRetries }} asked again for a report, ${{ steps: counters.stepRetries }} failed steps tried again`}
          </p>
        ) : null}
        {usage !== null && usage.roles.length > 0 ? (
          <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
            {usage.roles.map((entry) => {
              const color = run.roles.find((role) => role.id === entry.roleId)?.color;
              return (
                <li key={entry.roleId} className="flex items-center gap-1">
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: color ?? "var(--color-muted-foreground)" }}
                  />
                  <span className="text-foreground">{entry.roleName}</span>
                  <span className="tabular-nums">
                    {entry.usage === null ? "–" : formatThreadUsageInline(entry.usage)}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function Stat({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 sm:block">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}
