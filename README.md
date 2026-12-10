# Oh My Code (OM Code)

<!-- fork:begin — fork-only section. Keep this README fork-specific during upstream syncs. -->

> [!NOTE]
> **OM Code is a personal fork of [T3 Code](https://github.com/pingdotgg/t3code)** by [pingdotgg](https://github.com/pingdotgg). It is not affiliated with or supported by the T3 Code team. Please don't report OM Code issues upstream.

| Branch | Role                                                                                         |
| ------ | -------------------------------------------------------------------------------------------- |
| `main` | Byte-for-byte mirror of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) `main`.    |
| `work` | Default branch. Upstream plus the OM Code changes below. Branch from here and open PRs here. |

Upstream syncs are reviewed in PRs into `work`, with OM Code changes preserved on top of upstream. Fork-only tooling lives in [`fork/`](./fork/README.md), never in `scripts/`.

<!-- fork:end -->

OM Code is a GUI for the coding agents on your machine, with web, desktop, and mobile clients. It works with your existing subscriptions on Claude Code, Codex, Cursor, Grok Build, OpenCode, Google Antigravity, Kiro, and fx.

![OM Code thread view with the project-grouped sidebar](./fork/screenshots/thread-light.png)

![OM Code in dark mode with the project actions menu open](./fork/screenshots/project-menu-dark.png)

## What's different from T3 Code

- **OM Code branding** — name, app icons, favicon, loading splash, and a compact, flat look on web, desktop, and mobile.
- **Project-grouped sidebar** — threads are grouped and nested under their projects, idle projects fold away, project headers show task counts per state, and each header has a new-thread button.
- **Project actions menu** — hover a sidebar project header and click **…** (or right-click it) to rename the project, copy its path, open its routines or settings, or remove it.
- **Routines** — prompts that run on a schedule, per project (including **No project**). Click the calendar icon on a project header, choose **Routines…** from its menu, or run **Project routines** from the command palette to create, edit, pause, run, or delete them. The list shows each routine's next run and how its last run went. Each run starts a new thread under **Routines** inside the project; the group opens by itself while a run is still active. Routines are scheduled tasks, so they also appear in **Settings → Scheduled tasks**. They run only while OM Code is running: a daily or weekly run is skipped if the app was closed for more than 10 minutes past its time.
- **Scheduled tasks shortcut** — a calendar icon next to Usage at the bottom of the sidebar opens **Settings → Scheduled tasks**; hover it to see each task's schedule and next run.
- **Token usage and cost** — per-thread token usage and estimated cost, including a configurable thread-row item on web and mobile.
- **Reviewers** — one agent does the work; reviewers you pick check it in threads of their own: the **Critic** checks that it does what you asked, and the **Guard** rates whether it can go to production. Turn on **Autonomous** to let agents decide instead of asking you, and **Pull request** to end with one. See [Reviewers](#reviewers) below.
- **Chat column beside the thread details panel** — on wide windows the chat is centered in the space left of the floating thread details panel, instead of on the whole window.

Everything else follows upstream.

## Reviewers

A thread is always one main agent doing the work, as usual. Around it, you choose:

- **Reviewers.** After a turn of the main agent that changes files, each reviewer checks the changes in a thread of its own. It sees your request and the changes, never the main agent's reasoning, so it judges the result rather than the intent.
  - **Critic**: does the change do what you asked, and does it work? It turns your request into a checklist, looks for work you did not ask for, tries to break the change, and checks the main agent's claims. A finding blocks only with evidence (a file and line, or a command and what it printed). Blocking findings go back to the main agent, which fixes each one or rejects it with a reason; the Critic then checks again, once.
  - **Guard**: can this go to production? It rates five areas as low, medium or high risk, or unknown: production impact (how deep the change goes, breaking changes, rollback), security, verification (tests that cover the change and pass), docs and clarity, and alignment with the repository's rules. Any high or unknown holds the change; any medium ships it with notes. The Guard never edits code and never loops.
  - Your own reviewers, with their own focus, in **Settings → Reviewers**.
- **Plan first.** The main agent writes a plan with a "done when" list before it changes code, and waits for you to approve it. It may hand independent parts of the plan to subagents.
- **Autonomous.** Agents do not ask you or wait for approval. They decide, and log each decision (the options, the choice, why, and how to undo it) in `docs/decisions/<branch>.md` in the checkout, which is committed with the work. They still stop instead of deciding when a step is hard to undo or reaches past the task, such as deleting data, force-pushing or deploying. Pair it with the **Auto** or **Full access** permission mode, or the agent waits for approvals.
- **Pull request.** When the work is done and reviewed, OM Code commits it, pushes the branch and opens a pull request. Its description carries the review results and the Guard's ratings. When the Guard holds a change, an autonomous thread opens it as a draft; otherwise you choose whether to open it. Without this, the main agent ends with a summary and links. Changes the main agent makes in other repositories are published by the agent itself, from inside each checkout.

![Setting up a new thread: Critic, Guard and a pull request](./fork/screenshots/reviewers-setup.png)

**Set it up.** Tick these under the headline of a new thread, and pick reviewers from the **Reviewers** menu; the next new thread in the project starts with the same choice. In a running thread, change them in the thread details panel. Your message stays what you typed; a small chip after it carries the setup to the agent.

**Follow the review.** A panel above the composer shows each reviewer's verdict, the Guard's ratings, what the main agent fixed or rejected, the pull request, and the tokens and cost per reviewer. Open any reviewer's thread from the panel or the thread details panel to read its full review, or talk to it. **Review now** checks the current changes; **Stop review** stops a review. A message you send while a review runs stops it, since it reviews changes you have moved on from.

![The review panel: the Guard's ratings, and the pushed branch](./fork/screenshots/reviewers-review.png)

**Pick models.** Each reviewer runs the model you set in **Settings → Reviewers**, or the thread's own. A reviewer on a different model family than the main agent catches more. Built-in reviewers already know their job; instructions you add there go on top of it.

![Settings → Reviewers](./fork/screenshots/reviewers-settings.png)

Reviewers run on web and desktop; the mobile app doesn't have them yet. Reviewers are told not to edit files; agents are not technically stopped from editing.

## Running from source

Install and authenticate at least one provider first:

- Codex: [Codex CLI](https://developers.openai.com/codex/cli), then `codex login`
- Claude: [Claude Code](https://claude.com/product/claude-code), then `claude auth login`
- Grok Build: enable **Settings → Providers → Grok Build** and choose **Sign in**. It uses the bundled SDK (provider ID `cursor`), not the retired Grok CLI/ACP integration; no CLI is required ([setup guide](./docs/user/providers-grok.md)).
- OpenCode: [OpenCode](https://opencode.ai), then `opencode auth login`
- Antigravity: enable it in Settings, then use **Install Antigravity** and **Sign in with Google**
- Kiro: [Kiro CLI](https://kiro.dev/docs/cli/), then `kiro-cli login` ([setup guide](./docs/user/providers-kiro.md))
- fx: [fx](https://fx.sh), then `fx login` ([setup guide](./docs/user/providers-fx.md))

The repo uses [Vite+](https://viteplus.dev/guide/), so install the global `vp` command (`curl -fsSL https://vite.plus | bash`), then:

```bash
vp i                      # install dependencies
vp run dev                # server + web app
vp run dev:desktop        # desktop app in dev mode
vp run dist:desktop:dmg   # build a macOS desktop app
```

## Documentation

The docs in [docs/](./docs) come from upstream and still say "T3 Code"; they apply to OM Code unless a feature above says otherwise.

- [Permission modes](./docs/user/permission-modes.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Project settings](./docs/user/project-settings.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)
- Architecture: [docs/internals/01_architecture.md](./docs/internals/01_architecture.md)

## License

MIT, inherited from upstream. See [LICENSE](./LICENSE).
