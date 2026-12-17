# Agent review

Runs OM Code's reviewer prompts (`apps/server/src/om/agentRoles/prompts.ts`) on small synthetic checkouts. The Critic checks for unmet requests and unsupported claims. The Guard must flag breaking changes and unverified behaviour while passing a label edit and the reuse of a permission-checked action in the relevant areas. Performance must catch a new query per row and leave unrelated documentation gaps to the Critic.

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
- Cost: proxy quota only, 20 conversations per model at the default sample count.

## Add a case

Add an entry to `cases.ts`: the files before the change, the files it wrote, the user's messages, the main agent's last message, and what the reviewer must report. Name the source, such as a saved run that went wrong.
