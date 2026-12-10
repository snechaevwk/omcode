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
- **Agent modes and agent roles** — start a thread as a small team of agents instead of one: an architect plans, an implementer works through the plan, tests run, and QA and security review the result. Roles and modes are your own to define in **Settings → Agent modes**. See [Agent modes](#agent-modes) below.
- **Chat column beside the thread details panel** — on wide windows the chat is centered in the space left of the floating thread details panel, instead of on the whole window.

Everything else follows upstream.

## Agent modes

An agent mode is a team of **agent roles** and a flow between them. Pick one when you start a thread, and OM Code passes the work from role to role until the flow ends.

![Choosing an agent mode for a new thread](./fork/screenshots/agent-modes-picker.png)

**Start a mode.** In a new thread, choose a mode under the headline (**Solo agent** is the usual single agent). The chips next to it show the team. Send your task as usual.

**Built-in modes:**

| Mode            | Flow                                                                                                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Team**        | Architect plans → implementer does each plan step → tests → QA → security review → pull request. Failed tests and review requests go back to the architect, who decides what to act on.              |
| **Quick**       | Architect plans → implementer → tests → pull request. For small changes.                                                                                                                             |
| **Bugfix**      | Investigator finds the root cause and plans a failing test first (waits for your approval) → implementer → tests → QA → pull request. The investigator also decides on failed tests and QA requests. |
| **Investigate** | The investigator answers a question about the code or finds the cause of a problem, with evidence. Changes nothing.                                                                                  |
| **Plan only**   | Architect plans and waits for your approval. Nothing is implemented.                                                                                                                                 |
| **Review**      | QA → security review the uncommitted changes, or a branch the task names → the architect sorts their findings into a fix plan. Changes nothing.                                                      |

**Built-in roles:** Architect, Implementer, QA, Security reviewer, and Investigator.

Built-in modes and roles added or changed in a newer version don't show up in a settings file you already have. Click **Restore built-ins** in **Settings → Agent modes** to get them; it also resets any built-in you changed.

**How a run works:**

- The mode's first role, usually the architect, works in your thread, so its plan lands where you can read it.
- The other roles each get a thread of their own. These threads stay out of the sidebar. They are listed, with the one working now, in the thread details panel on the right, and open from there or from the run panel.
- All roles change files only in the run's checkouts, so tests and reviews see the work. They can read anything, but are told not to switch branches, move to other checkouts or commit. To keep a run off your main checkout, start the thread in a new worktree.
- **Fixes in other repositories.** The run's checkout is your thread's own, unless the fix belongs somewhere else. Then the role that writes the plan finds the repositories, sets up a checkout in each the way your own agent rules say (for example a new worktree or workspace on a task branch), and lists them in the plan. The whole run works there: each plan step names its checkout, tests run in each one, and reviews look at all of them. So a thread in a hub project can fix several repositories without you opening a thread in each.
- **Pull requests.** Team, Quick and Bugfix end by publishing: in each checkout that changed, the lead commits, pushes and opens a pull request. For other repositories it uses the command line inside that checkout (such as `gh pr create`), since the app's pull request tools only reach your thread's own branch. If a pull request can't be opened, you get the pushed branch's link and the reason instead. Investigate, Plan only and Review change nothing, so they never commit or publish.
- When a role hits something no role in the run can get past, such as missing access or a decision only you can make, it reports a **blocker** and the run waits for you.
- While the run goes on, your thread shows as **Working** in the sidebar, even when another role is doing the work.
- Each step ends with a structured report, and what it reports picks the next step. For example, QA reporting `changes` sends the work back to the architect.
- Runs keep going after OM Code restarts.
- When a run finishes, the lead role writes the result in your thread: what was done, the files changed in each checkout, test and review results, what is left open, and links to the pull requests or pushed branches and to the role threads. Modes whose every step ran in your thread, such as Investigate and Plan only, already end with their answer there.

**Follow and steer a run.** A panel above the composer shows the run's tokens and time, draws the flow live, and lists the plan and every handoff. Click a step in the diagram, or a handoff row, to see what that step reported (the plan with its instructions, review issues, the architect's decisions, failing test output), with a link to that role's thread. When a run waits for you, the panel offers:

- **Approve**, or **Redo** with a note, after a step that asks for approval.
- **Answer and redo**, **Continue anyway** or **Abort** when a role reports a blocker. Your answer goes to the role, which does its step again.
- **Continue anyway** when a loop limit stops a run that keeps bouncing between two steps.
- **Retry step** after a failure.
- **Abort** at any time.

**Run stats.** The panel header shows the run's tokens and estimated cost. The panel itself has a **Stats** block:

- tokens in and out, and the estimated cost, added up over every thread the run used, and split per role
- how long the run took, and how many steps ran
- **cycles**: how often work was sent back (failed tests, requested changes, a blocked step), and along which route, for example `tests → review ×1`
- **retries**: a role asked again for its report, or a failed step tried again
- **redos**, and **limit overrides** (Continue anyway)

![A run waiting for approval after the architect's plan](./fork/screenshots/agent-modes-approval.png)

![A finished run with one step's report opened](./fork/screenshots/agent-modes-step-output.png)

![Run stats: tokens per role, cycles and retries](./fork/screenshots/agent-modes-stats.png)

![A run waiting on a blocker: the repository isn't on this machine](./fork/screenshots/agent-modes-blocker.png)

![A run started in one project that fixed a separate repository: the plan works in a worktree of that repository](./fork/screenshots/agent-modes-other-repository.png)

![The result in the main thread after the pull request step: the pushed branch, and why no pull request could be opened](./fork/screenshots/agent-modes-pull-request.png)

**Manage roles and modes** in **Settings → Agent modes**:

- **Roles** — name, colour, instructions (added to every step the role does), model and effort (or the model picked for the thread), and permissions. One role can be used by any number of modes. A role that a mode uses can't be deleted.
- **Modes** — each mode is shown as its flow. The editor has a live diagram and a card per step. On each card, pick the role (or a built-in action: **Run tests**, **Open pull request**) and what the step reports. Then choose where each outcome goes and how many times a loop may repeat. You can make a step repeat for each plan step or wait for your approval. **Restore built-ins** brings back the original modes and roles.

![Settings → Agent modes](./fork/screenshots/agent-modes-settings.png)

Roles can't be technically blocked from editing files. A read-only role (architect, investigator, QA, security) is asked not to in its instructions. Agent modes run on web and desktop; the mobile app doesn't have them yet.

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
