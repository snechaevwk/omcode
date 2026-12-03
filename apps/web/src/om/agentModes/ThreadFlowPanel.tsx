// Above the composer of a thread that runs an agent mode: where the run is, what each role
// reported, and the buttons for a run that waits for you.
import { useNavigate } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgentModeRun,
  AgentModeRunEntry,
  AgentModesControlInput,
  EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { FlowDiagram } from "./FlowDiagram";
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
  const [open, setOpen] = useState<boolean | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<number | null>(null);
  const control = useAtomCommand(agentModes.control, {
    label: "agent mode control",
    reportFailure: false,
  });
  // Opens by itself while the run needs you; otherwise it stays as the user left it.
  const expanded = open ?? run.status === "waiting";
  const step = run.mode.steps.find((candidate) => candidate.id === run.current);
  const role = run.roles.find((candidate) => candidate.id === step?.role);
  const statusText: Record<AgentModeRun["status"], string> = {
    running: gt("Running"),
    waiting:
      run.waiting === "approval" ? gt("Waiting for your approval") : gt("Stopped at a limit"),
    completed: gt("Finished"),
    failed: gt("Failed"),
    cancelled: gt("Aborted"),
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
          title: gt("Could not update the run"),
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
        onClick={() => setOpen(!expanded)}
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
        <span className={cn("ml-auto shrink-0 text-xs font-medium", STATUS_CLASS[run.status])}>
          {statusText[run.status]}
        </span>
      </button>
      {expanded ? (
        <div className="space-y-3 border-t border-border px-3 pt-2 pb-3">
          <FlowDiagram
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
            <p className="text-xs text-muted-foreground">{run.detail}</p>
          ) : null}
          {run.plan !== null && run.plan.steps.length > 0 ? (
            <div className="space-y-1">
              <p className="text-xs font-medium">
                <T>Plan</T>
              </p>
              <ul className="space-y-0.5 text-xs">
                {run.plan.steps.map((planStep) => (
                  <li key={planStep.id} className="flex gap-2">
                    <span
                      className={cn(
                        "w-14 shrink-0 font-mono",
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
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {run.history.length > 0 ? (
            <div className="space-y-1">
              <p className="text-xs font-medium">
                <T>Handoffs</T>
                <span className="ml-2 font-normal text-muted-foreground">
                  <T>Click a step or a row to see what it reported.</T>
                </span>
              </p>
              <ul className="max-h-72 space-y-0.5 overflow-y-auto text-xs">
                {run.history.map((entry, index) => (
                  <HandoffRow
                    key={`${entry.at}:${entry.step}`}
                    entry={entry}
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
                    placeholder={gt("What should change? (for Redo)")}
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
    </div>
  );
}

function HandoffRow({
  entry,
  open,
  onToggle,
  onOpenThread,
}: {
  readonly entry: AgentModeRunEntry;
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
        <span className="w-20 shrink-0 truncate font-mono text-muted-foreground">{entry.step}</span>
        <span className="w-16 shrink-0 font-mono">{entry.outcome}</span>
        <span className={cn("min-w-0 flex-1 text-muted-foreground", !open && "truncate")}>
          {open ? entry.by : entry.summary}
        </span>
        {open ? null : <span className="shrink-0 text-muted-foreground">{entry.by}</span>}
      </button>
      {open ? (
        <div className="space-y-2 px-1 pt-1 pb-2">
          <p className="whitespace-pre-wrap text-foreground">{entry.summary}</p>
          {entry.details === undefined ? null : (
            <pre className="max-h-60 overflow-auto rounded-sm bg-background p-2 font-mono text-3xs whitespace-pre-wrap text-muted-foreground">
              {entry.details}
            </pre>
          )}
          {onOpenThread === undefined ? null : (
            <button
              type="button"
              className="cursor-pointer text-primary underline-offset-2 hover:underline"
              onClick={onOpenThread}
            >
              {gt("Open the {role} thread", { role: entry.by })}
            </button>
          )}
        </div>
      ) : null}
    </li>
  );
}
