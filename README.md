<p align="center">
  <img src="docs/images/fox/banner.svg" alt="review-fox: pull request reviews with a team of Claude agents" width="880">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#usage"><b>Usage</b></a> ·
  <a href="#configuration"><b>Configuration</b></a> ·
  <a href="#security-model"><b>Security model</b></a>
</p>

review-fox runs on your machine and reviews GitHub pull requests, or your own work before you push it, with a pack of Claude reviewers. Pick a PR and they get to work at once: each one reads the change for its own kind of problem, and what they find comes back as draft comments for you to keep, edit or bin. Open the diagram and another agent draws a map of the code the PR touches. Nothing goes to GitHub until you have read the review and said yes.

Free and open source (Apache 2.0). It uses your own `gh` and Claude Code logins.

![A finished review: the agents and changed files on the left, the draft comments they wrote on the right](docs/images/session.png)

## What it does

<table>
<tr>
<td width="140" align="center"><img src="docs/images/fox/sniff.svg" alt="" width="96"></td>
<td>

### A team of reviewers, side by side

Security, Performance, Code Quality / Standards and Domain Rules run in parallel, plus any reviewer a repo writes for itself. Each card shows how it is getting on, what it found and, with Claude Code, the tokens it used.

</td>
</tr>
<tr>
<td align="center"><img src="docs/images/fox/tilt.svg" alt="" width="64"></td>
<td>

### Reviews by your project's rules

Reviewers read the repo's own `CLAUDE.md` / `AGENTS.md`, ADRs, linter configs and `.pr-review/rules/`, always from the base branch, so a PR can't rewrite the rules it is judged by. ADRs go out as titles to look up, each with the command that prints it. An ADR the PR edits, renames or deletes goes out as its text at the base, through the normal rule reader: cut at 20,000 characters and marked truncated, like every other rule file. When the PR edits, renames or deletes any ADR, the Standards reviewer gets all of them that way, not only the changed ones. An ADR that the repo's large-PR exclusions leave out of the review doesn't count as changed.

</td>
</tr>
<tr>
<td align="center"><img src="docs/images/fox/map.svg" alt="" width="80"></td>
<td>

### A map of the change

The Cartographer draws the part of the system the PR touches, in layers and groups, with changed parts lit up and findings pinned to their boxes. Click a box for its code, expand it to pull in its neighbours, or ask Claude about it.

</td>
</tr>
</table>

![The change map: changed parts outlined, findings marked on their boxes](docs/images/change-map.png)

Every draft gets its own piece of the map too. Open a draft, press **Diagram**, and you see exactly where that one change sits: the box it is in and the boxes it links to, right under the comment, without leaving the list.

![A single draft with its own diagram underneath: the changed box, its neighbours and the links between them](docs/images/draft-diagram.png)

<table>
<tr>
<td width="140" align="center"><img src="docs/images/fox/ponder.svg" alt="" width="124"></td>
<td>

### Drafts you decide on

Every finding becomes a draft beside its code. Open one to see its lines or its corner of the map, then Accept, Edit or Discard, from the keyboard if you like (`j` / `k`, `a` / `d`). Select any code to add your own comment or ask "Explain this code".

</td>
</tr>
</table>

![The code view: the diff with the draft in the margin beside its lines](docs/images/code-view.png)

<table>
<tr>
<td width="140" align="center"><img src="docs/images/fox/hop.svg" alt="" width="88"></td>
<td>

### No nagging about the same thing twice

review-fox remembers what was already raised, accepted or dismissed on a PR. Repeats are folded away, and when the PR gets new commits the next review looks only at what changed.

</td>
</tr>
<tr>
<td align="center"><img src="docs/images/fox/carry.svg" alt="" width="116"></td>
<td>

### One tidy review, posted when you say so

Claude merges and tidies the accepted drafts (yours stay as you wrote them), you preview and edit the result, then it goes up as one GitHub review: Comment, Request changes or Approve. Replies to your comments show up as follow-ups, with an answer drafted for you.

</td>
</tr>
<tr>
<td align="center"><img src="docs/images/fox/dig.svg" alt="" width="96"></td>
<td>

### Review your own work first

**Review my changes** reviews your working tree (unpushed commits, staged, unstaged and new files) against a base you pick, without touching your checkout. Export the result as Markdown.

</td>
</tr>
<tr>
<td align="center"><img src="docs/images/fox/sleep.svg" alt="" width="112"></td>
<td>

### Pick up where you left off

Sessions are saved, so you can close the tab and come back later. Every screen has its own address you can bookmark, and there are twelve colour themes.

</td>
</tr>
</table>

![The same review in three of the twelve themes: Forest, Daylight and Sand](docs/images/themes.png)

### Safe by default

With Claude Code, the default, agents only read: each runs in Claude Code's sandbox, with no writes to your code (under hc, only its own findings file) and no network, and without your own Claude settings, hooks or MCP servers. A tool set with `REVIEW_FOX_AGENT_COMMAND` is not isolated. PRs are checked out into separate worktrees, so with Claude Code your checkout is never touched. See the [security model](#security-model).

## Requirements

- Linux or macOS
- Node.js >= 22.20 and npm
- git
- [GitHub CLI](https://cli.github.com) (`gh`), logged in (`gh auth login`)
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`): the install script needs it; logged in, unless `REVIEW_FOX_AGENT_COMMAND` names another tool
- Optional: `hc` (herdr-core). When it is on your PATH, its server answers and its terminals can start `claude`, each agent runs as an interactive `claude` in an hc terminal you can attach to; otherwise agents run headless with `claude -p`.

## Install

```sh
git clone https://github.com/froogle/review-fox.git
cd review-fox
scripts/update.sh
scripts/install.sh
```

`scripts/update.sh` moves the checkout to the latest release (it needs `gh`, logged in). `scripts/install.sh` checks the prerequisites, runs `npm ci`, builds the UI and links `~/.local/bin/review-fox` to `bin/review-fox` in the checkout (it warns if `~/.local/bin` is not on your PATH). No root needed. `scripts/install.sh --uninstall` removes the launcher and leaves your data in `~/.review-fox` alone. To update later, see [Updating](#updating).

## Updating

Stop review-fox, then in the checkout run:

```sh
scripts/update.sh          # the latest release
scripts/update.sh v0.2.0   # a specific release, e.g. to go back one
```

It fetches the release tags, checks out the release, runs `npm ci` and builds the UI, and writes its output to `~/.review-fox/update.log` (in `REVIEW_FOX_HOME` when set). It refuses to run when the checkout has uncommitted or untracked changes, so it can't overwrite your edits. If it fails, it keeps your previous dependencies in `.update-backup/` until the next run. Start `review-fox` again when it's done.

If you cloned `main` before releases existed, your checkout has no `scripts/update.sh` yet: run `git pull` once, then `scripts/update.sh`. From then on you get the update banner.

When a newer release is out, a banner says so. It offers an **Update & restart** button when review-fox was started with the `review-fox` command and the checkout is a clean copy of its release (HEAD at the `v<version>` tag, no local changes). Otherwise the banner says why and points at `scripts/update.sh`. The button waits while agents are running. It restarts review-fox into the new release and the page reloads when it's back. If the update fails, review-fox goes back to the previous release and the banner names the log. In releases after v0.1.1, going back doesn't need the network. If you started review-fox from v0.1.1 or earlier, going back still reinstalls the dependencies and needs the network until you next start review-fox by hand. See [ADR 0006](docs/adr/0006-self-update-via-the-launcher.md).

## Usage

```sh
review-fox                     # start the server and open the browser
review-fox --host 127.0.0.1    # only reachable from this machine
review-fox --port 5000 --no-open
review-fox --version           # print the version
review-fox --help
```

| Flag            | Default                     | Meaning                                                                                                                                                                   |
| --------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--host <addr>` | `0.0.0.0` (every interface) | Address to bind (env `HOST`)                                                                                                                                              |
| `--port <n>`    | `4317`                      | Port (env `PORT`)                                                                                                                                                         |
| `--no-open`     |                             | Don't open the browser (env `REVIEW_FOX_NO_OPEN`)                                                                                                                         |
| `--version`     |                             | Print the version and exit                                                                                                                                                |
| `--rebuild`     |                             | Rebuild the UI before starting. The launcher already rebuilds when files under `web/` or `shared/`, `vite.config.ts` or `package-lock.json` are newer than the last build |

At startup it prints the URL it answers on: for a single address, that address; when bound to every interface, the localhost URL and each network URL.

**Reviewing a PR**

1. Pick a repo. review-fox lists the git repos under your repo folders (Settings, or `REVIEW_FOX_ROOTS`; default `~/develops`).
2. Pick a PR from the repo's page: your PRs with feedback waiting, PRs where your review was requested, or all your open PRs. The search box finds any open PR by author, title or number, and takes a pasted PR URL, which it looks up and asks about like any picked PR.
3. review-fox fetches the PR head into a worktree under `~/.review-fox/worktrees/` and starts the reviewers. At most five agents run at once.
4. Open **Diagram** to explore the map: the first time you open one in a session, the Cartographer starts drawing it. Open code, read findings and work through the draft queue. Re-run a reviewer with extra instructions, or **Re-run everything**.
5. **Post review…**: preview the consolidated review, edit it, pick Comment / Request changes / Approve and confirm.
6. **← Back** leaves the session open with its agents running; reopen it from **Open sessions**. **Close session** shuts it down and removes the worktree.

**Reviewing your own changes**: on a repo's page click **Review my changes**, pick a base (default: the merge-base with the remote's default branch) and start. review-fox snapshots your working tree into a commit object and reviews that; your branch, index, files and stash are never modified. **Refresh snapshot** picks up later edits, and **Export review** gives you the result as Markdown.

**Updates**: when a newer release is out, a banner at the top of every page says so, with its release notes and **Skip this version**. See [Updating](#updating).

**Addresses**: each screen has its own address, so you can bookmark a repo's page or a session, reload it, or use the browser's Back and Forward. The tab title names the screen.

Keyboard: `[` shows or hides the left rail (agents and changed files); Esc leaves the code view; with focus in the drafts list, `a` / `d` accept / discard the current suggestion and `j` / `k` move between drafts.

## Configuration

**Settings** (gear icon): theme, text size, repo folders to scan (saved folders replace `REVIEW_FOX_ROOTS`), scan depth and **Check for updates** (on by default; when off, review-fox never asks GitHub for releases). The panel also shows the running version.

**Environment variables**

| Var                  | Default                       | Purpose                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REVIEW_FOX_HOME`    | `~/.review-fox`               | App data: SQLite database, worktrees, agent run files                                                                                                                                                                                                                                                                                                                                    |
| `REVIEW_FOX_ROOTS`   | `~/develops`                  | Colon-separated folders scanned for git repos, used until folders are saved in Settings                                                                                                                                                                                                                                                                                                  |
| `HOST`               | `0.0.0.0`                     | Bind address (`--host` wins)                                                                                                                                                                                                                                                                                                                                                             |
| `PORT`               | `4317`                        | Port (`--port` wins)                                                                                                                                                                                                                                                                                                                                                                     |
| `REVIEW_FOX_NO_OPEN` | unset                         | Set to skip opening the browser (same as `--no-open`)                                                                                                                                                                                                                                                                                                                                    |
| `REVIEW_FOX_RUNNER`  | `hc` if available, else `cli` | `hc` runs each agent as an interactive `claude` in a herdr-core terminal named `review-<pr>-<agent>-<repo hash>`; `cli` runs `claude -p`. Unset, the server uses hc when `hc` is on PATH, its server answers and its terminals can start `claude`, else the CLI, logging why (the Agents rail then shows "Headless agents · hc unavailable"). See [ADR 0002](docs/adr/0002-hc-runner.md) |

To run agents through another command-line tool in place of Claude Code:

- `REVIEW_FOX_AGENT_COMMAND` (unset by default): the absolute path of the tool to run, e.g. `/home/me/bin/review-tool.sh`. It is one executable with no arguments: the value is trimmed, then refused at start-up if it is not an absolute path or has whitespace inside it, so a path with a space is refused too; put the tool, or a wrapper, at a path without spaces. It runs without a shell. It gets the prompt and a JSON Schema on stdin and prints its answer as a JSON object on stdout; if it prints anything else, progress lines included, the answer goes in a fenced code block at the end. It runs in a checkout of the PR (for the Cartographer's base map, of its base commit) with the server's whole environment, except that its `PATH` keeps only the absolute entries of the server's `PATH` (`/usr/bin:/bin` when none is left; with no `PATH` set, the environment is passed unchanged), so point it at a wrapper script that runs the tool with its read-only flags and flags that make it ignore project config. Only `PATH` is cleaned: other path and preload variables (`PYTHONPATH`, `NODE_PATH`, `LD_LIBRARY_PATH`, `LD_PRELOAD`, `PERL5LIB`, `RUBYLIB`, `CLASSPATH`) pass as they are, and a relative entry in one of them (and, in most, an empty one) resolves in the PR's checkout. Set `PYTHONPATH`, `NODE_PATH`, `PERL5LIB`, `RUBYLIB` and `CLASSPATH` in the wrapper. `LD_PRELOAD` and `LD_LIBRARY_PATH` must have no empty or relative entry in the server's own environment: the system loader reads them before the wrapper's first line runs, so the wrapper cannot clean them. In that script use absolute paths for everything, the interpreter included (`/usr/bin/node`, not `node`): a relative path, a version-manager shim (asdf, mise and pyenv read `.tool-versions` or `.python-version` from the working folder) or a runtime that reads config there (bun, tsx, deno, `uv run`, `npx`) would pick up files the PR can supply. A `#!/usr/bin/env` shebang, in the wrapper or in the tool it runs, is still a `PATH` lookup, so a shim on `PATH` reads the PR's version files: give the wrapper a fixed shebang (`#!/bin/sh`) and call the tool through its interpreter's absolute path. The tool picks its own model: `model` in `.pr-review/config.json` doesn't reach it, and `allowedCommands` only reaches it as a line in its prompt: nothing grants or limits the commands it runs (`timeoutMinutes` still applies). Its cards show 0 tokens. Overrides `REVIEW_FOX_RUNNER`. See [ADR 0011](docs/adr/0011-ai-providers.md).
- `REVIEW_FOX_AGENT_NAME` (default: the command's file name): the provider name recorded on each agent run of `REVIEW_FOX_AGENT_COMMAND`, and on its comments in the review API, for when the command is a wrapper script. It is refused if it is `claude-code` in any letter case, and so is a command whose file is named that, unless `REVIEW_FOX_AGENT_NAME` gives another name.

With the hc runner, a running agent's card has **Open in terminal**. The server runs `xdg-terminal-exec hc attach <name>`, which opens your default terminal emulator, and the card also shows the `hc attach <name>` command so you can run it by hand if no window opens. Ctrl+\ detaches. The run ends, and its terminal is killed, as soon as claude finishes a turn with its findings written (if they are missing or malformed it gets one reminder and one more turn), so steer it before then. Token usage and the transcript come from the session log claude writes under `~/.claude/projects/` (`$CLAUDE_CONFIG_DIR/projects/` when that is set), which is deleted when the run ends. The run also says yes to claude's "trust this folder" prompt, which claude records for the repo in `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json` when set); that entry is removed again when the last run in the repo ends, unless you had trusted the repo yourself. Cards show tokens, not cost.

**Per-repo configuration** lives in `.pr-review/` in the reviewed repo and is always read from the PR's **base** commit, so a PR can't change the rules it is reviewed by:

```
.pr-review/
  config.json            # models, timeouts, exclusions, allowed commands per reviewer
  rules/
    domain/*.md          # domain rules for the Domain reviewer
    security/*.md        # extra or overriding rules for a built-in reviewer
    performance/*.md
    standards/*.md
  reviewers/*.md         # extra reviewers
```

`.pr-review/config.json` (every key optional; unknown keys are an error shown in the UI):

```json
{
  "reviewers": {
    "security": { "model": "sonnet", "timeoutMinutes": 30 },
    "standards": { "allowedCommands": ["npm run lint"] }
  },
  "exclusions": ["**/*.snap"],
  "largePrThreshold": 5000
}
```

Keys under `reviewers`: `security`, `performance`, `standards`, `domain`, `cartographer`, plus any extra reviewer's key (below). `exclusions` are added to the default large-PR exclusions; `"!<glob>"` removes the default written exactly that way (e.g. `"!**/package-lock.json"` to review the lockfile; the defaults are listed in `server/review/largePr.ts`). Each allowed command is plain words (no shell operators, quotes, wildcards or colons) and becomes a `Bash(<cmd>:*)` rule for that reviewer only, still in `dontAsk` mode inside the sandbox (read-only worktree, no network).

Extra reviewers: each `.pr-review/reviewers/<key>.md` at the **base** commit is one more reviewer, run alongside the built-ins with the same prompt contract, output schema, verdict colours and suggested drafts, and its own card. The file name is the key (lowercase letters, digits, `-`, `_`), which is also its key under `reviewers` in `config.json` and its `.pr-review/rules/<key>/` folder. The name is front matter `name:` if present, else the first `# Heading`, else the key. The rest of the file is the reviewer's instructions. Default model `sonnet`; model, timeout and allowed commands come only from `config.json` (front matter other than `name` is refused, so a prompt file can't grant itself tools). Files named after a built-in agent (`security`, `performance`, `standards`, `domain`, `cartographer`, `follow-up`) or otherwise unusable are not run and are listed as errors in the rail.

```markdown
---
name: Accessibility
---

Check every new interactive element has an accessible name and keyboard support.
```

## Security model

- **With Claude Code, agents only read.** Each reviewer is a `claude` process with an explicit tool allowlist (read, search and read-only git), in `dontAsk` permission mode (anything not allowed is refused, never prompted), inside Claude Code's sandbox with writes to the worktree denied and no network. A repo can allow specific extra commands per reviewer in `.pr-review/config.json`; they run under the same sandbox. Bypass-permissions mode is never used. See [ADR 0001](docs/adr/0001-claude-cli-reviewer-flags.md).
- **Your own Claude setup stays out.** With Claude Code, agents run without your user-level settings, `CLAUDE.md`, hooks, plugins or MCP servers; only the reviewed project's files and the reviewer prompt apply.
- **Other tools are not isolated.** With `REVIEW_FOX_AGENT_COMMAND` set, the two points above don't apply, and nor do "Your checkout is never touched" and "Nothing is posted without you" below: the tool runs in a checkout of the PR (for the Cartographer's base map, of its base commit) with the server's whole environment, `PATH` aside (only `PATH` is cleaned; see `REVIEW_FOX_AGENT_COMMAND`), so it can write anywhere you can and run `gh` as you, and only its own flags limit what it can do. The command is one absolute path with no arguments, so its flags go in a wrapper script, and keeping that script safe is up to you: make the tool read-only, have it ignore project config, and use absolute paths for everything in the script (see `REVIEW_FOX_AGENT_COMMAND` above). Use `--host 127.0.0.1` unless you trust the network. See [ADR 0011](docs/adr/0011-ai-providers.md).
- **The PR can't rewrite its own rules.** Rules, `CLAUDE.md` / `AGENTS.md`, extra reviewers and `.pr-review/config.json` are read from the base commit, not the PR head. PR text, code and comments are treated as untrusted data in the prompts, and agent output is rendered without raw HTML or images.
- **Your checkout is never touched.** PRs are reviewed in separate worktrees under `REVIEW_FOX_HOME`; local mode snapshots your working tree without changing HEAD, the index, files or stash.
- **Nothing is posted without you.** The review goes to GitHub only after the preview and your confirmation, as your `gh` user.
- **Updates come from the official releases.** Update & restart installs only the latest GitHub release of froogle/review-fox, from its tag; tags aren't signed. Anyone who can reach the server can start that update, and the request is JSON-only, so a web page you visit can't. See [SECURITY.md](SECURITY.md) and [ADR 0006](docs/adr/0006-self-update-via-the-launcher.md).
- **No authentication.** The server binds `0.0.0.0` by default so you can reach it from your other machines (e.g. over Tailscale), and anyone who can reach the port can use it, including posting reviews as you. Only run it on a trusted network, or pass `--host 127.0.0.1` to keep it local. It is a single-user tool.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers
setting up a development checkout, the quality gate every change must pass, and where the
architecture, module, styling and engineering docs live. Please report security problems
privately: see [SECURITY.md](SECURITY.md).

## License

Apache 2.0, (c) 2026, Peter Wright. See [LICENSE](LICENSE).

## Credits

(c) 2026, Peter Wright.
