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

OM Code is a GUI for the coding agents on your machine, with web, desktop, and mobile clients. It works with Claude Code, Codex, OpenCode, Grok Build, Google Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, OM Code can control it.

![OM Code thread view with the project-grouped sidebar](./fork/screenshots/thread-light.png)

![OM Code in dark mode with the project actions menu open](./fork/screenshots/project-menu-dark.png)

## What's different from T3 Code

- **OM Code branding** — name, app icons, favicon, loading splash, and a compact, flat look on web, desktop, and mobile.
- **Project-grouped sidebar** — threads are grouped and nested under their projects, idle projects fold away, project headers show task counts per state, and each header has a new-thread button.
- **Project actions menu** — hover a sidebar project header and click **…** (or right-click it) to rename the project, copy its path, open its automations or settings, or remove it.
- **Automations** — prompts that run on a schedule, per project (including **No project**). Click the calendar icon on a project header, choose **Automations…** from its menu, or run **Project automations** from the command palette to create, edit, pause, run, or delete them. The list shows the next run and how the last run went. Runs that start new threads appear under **Automations** inside the project; the group opens by itself while a run is active. Tasks that reuse a thread leave it in its existing group. Automations also appear in **Settings → Scheduled tasks** and run while the target environment is online.
- **Scheduled tasks shortcut** — a calendar icon next to Usage at the bottom of the sidebar opens **Settings → Scheduled tasks**; hover it to see each task's schedule and next run.
- **Token usage and cost** — per-thread token usage and estimated cost, including a configurable thread-row item on web and mobile.
- **Reviewers** — a Critic and a Guard check the agent's work in their own threads. Optional autonomous mode and pull request. See [Reviewers](#reviewers).
- **Chat column beside the thread details panel** — on wide windows the chat is centered in the space left of the floating thread details panel, instead of on the whole window.

Everything else follows upstream.

## Reviewers

One main agent does the work. Per thread, you can add:

- **Reviewers**: they check each turn that changes files, in their own threads. They see your request and the diff, not the agent's reasoning.
  - **Critic**: does it do what you asked? Findings block only with evidence. The agent fixes or rejects each one, and the Critic checks once more.
  - **Guard**: can it ship? It rates impact, security, verification, docs and alignment. **Pass** means the area has no material concern. A medium risk adds a note. A high or unknown risk holds the change.
  - **Performance**: checks what the change costs at realistic usage levels, such as extra queries per row, repeated renders or growing memory use.
  - Your own, in **Settings → Reviewers**. Each reviewer has its own model.
- **Plan first**: a plan with a "done when" list, which you approve before any code.
- **Autonomous**: agents decide instead of asking, and log decisions in `docs/decisions/<branch>.md`. They still stop before risky steps, such as force-pushing. Use the **Auto** or **Full access** mode.
- **Pull request**: OM Code commits, pushes and opens a PR with the review results. With this step off, OM Code opens only PRs requested by the agent.
  - Then it watches the PR until it merges or closes. The agent fixes the comments it agrees with and replies to the rest.
  - Commits, the PR and replies go out under your name, with no agent or model credits.

![Setting up a new thread: Critic, Guard and a pull request](./fork/screenshots/reviewers-setup.png)

Pick these under a new thread's headline, or in a running thread's details panel. A small chip carries the setup to the agent, so your message stays as you typed it.

The panel above the composer shows each reviewer's latest verdict, separately from the pull request link. Expand it to see the findings, the Guard's ratings, and how the main agent responded.

To check again, expand the panel and select **Run agent review**, or **Review and open pull request** if both steps are enabled. Rerunning the review can publish a PR the agent has already requested, even with the pull request step off.

When a Guard hold waits for you, use the fix button (for example, **Fix high risks**) to send the blocking ratings and evidence straight to the main agent. If the agent changes files, the reviewers check the new changes. You can also open the PR anyway or open it as a draft. In autonomous mode, a held PR opens as a draft without waiting for you.

![The Guard's ratings and the button to fix the blocking risks](./fork/screenshots/reviewers-review.png)

![Settings → Reviewers](./fork/screenshots/reviewers-settings.png)

Web and desktop only. Reviewers are told not to edit files, but nothing stops them.

## Running from source

Install and authenticate at least one provider first:

- Codex: [Codex CLI](https://developers.openai.com/codex/cli), then `codex login`
- Claude: [Claude Code](https://claude.com/product/claude-code), then `claude auth login`
- Grok Build: enable **Settings → Providers → Grok Build** and choose **Sign in**. It uses the bundled SDK (provider ID `cursor`), not the retired Grok CLI/ACP integration; no CLI is required ([setup guide](./docs/user/providers-grok.md)).
- OpenCode: [OpenCode](https://opencode.ai), then `opencode auth login`
- Antigravity: enable it in Settings, then use **Install Antigravity** and **Sign in with Google**
- Kiro: [Kiro CLI](https://kiro.dev/docs/cli/), then `kiro-cli login` ([setup guide](./docs/user/providers-kiro.md))
- Pi: enable **Settings → Providers → Pi**, then follow the [setup guide](./docs/user/providers-pi.md)
- Muse Code: enable it in **Settings → Providers** and follow the [setup guide](./docs/user/providers-muse.md)
- GitHub Copilot: enable **Settings → Providers → GitHub Copilot**, then choose **Sign in** ([setup guide](./docs/user/providers-copilot.md)).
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
