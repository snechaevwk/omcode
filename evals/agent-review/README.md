# Agent review

Runs OM Code's reviewer prompts (`apps/server/src/om/agentRoles/prompts.ts`) on small synthetic checkouts and checks two things. The Critic must catch a request that was not met, or a claim the diff does not back. It must not block on taste. The Guard must rate a breaking change as high production impact, and must not rate an untested change as well verified. It must also leave an isolated docs fix at low impact.

The model gets the real prompt and report schema. Its tools are `read_file`, `list_files`, `grep`, and a `shell` that answers `git diff` and `git status` and refuses everything else, the way a checkout without dependencies would. It submits its report through `t3_submit_output`. The grader reads the report, not the prose.

## Run

```sh
cd evals
pnpm agent-review --out runs/baseline
pnpm agent-review --out runs/after --case missing-requirement --model gpt-6-luna
```

- Models go through the CLIProxyAPI provider in your Codex config, as in [test-signal](../test-signal/README.md#run). Default models: `gpt-6.1-terra` and `gpt-6-luna`.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 2), `--concurrency <n>` (default 6), `--reasoning <level>` (default `medium`).
- `summary.md` lists each case per model with its passes and why each sample passed or failed. `results.ndjson` keeps every report.
- Cost: proxy quota only, about 12 model conversations per model for a full run.

## Add a case

Add an entry to `cases.ts`: the files before the change, the files it wrote, the user's messages, the main agent's last message, and what the Critic or Guard must report. Name the source, such as a saved run that went wrong.
