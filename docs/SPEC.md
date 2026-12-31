# review-fox — Specification

A local, web-based agentic harness for reviewing GitHub pull requests. You pick a local repo and a PR; review-fox checks it out as an isolated workspace, runs parallel Claude reviewer agents (security, performance, code quality/standards, domain rules), draws a change-centric system diagram of the area under review, lets you read the code and draft comments, and finally has Claude tidy and post the review to GitHub — only after you preview and confirm.

Status: the original design (2026-11-28), since built. For how the code works now, see [docs/engineering/](engineering/).

---

## 1. Goals and non-goals

**Goals**

- Make it possible to review high-volume (often AI-generated) PRs without losing the big picture: a diagram of how the affected part of the system works, with changed parts highlighted.
- Make deep, specialist review (security, performance, standards, domain rules) cheap by running it in parallel agents.
- Keep the human in control: nothing reaches GitHub without explicit preview and confirmation.

**Non-goals (v1)**

- Multi-user, remote hosting, or authentication. Single user. The server binds `0.0.0.0` by default so the same user can reach it from another machine on a trusted network (e.g. Tailscale); there is no auth, and startup says so. `--host 127.0.0.1` keeps it local.
- GitLab / Bitbucket. GitHub only.
- Agents executing PR code (tests/builds) by default.

---

## 2. Stack and runtime

| Concern      | Choice                                                                                                                                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Language     | TypeScript throughout                                                                                                                                                                                                                                                                                                                      |
| Server       | Node + Fastify, bound to `0.0.0.0` by default (`--host`/`HOST` override), no auth                                                                                                                                                                                                                                                          |
| Frontend     | React + Vite                                                                                                                                                                                                                                                                                                                               |
| Live updates | Server-Sent Events (agent status, findings, transcript)                                                                                                                                                                                                                                                                                    |
| Storage      | SQLite via `better-sqlite3` at `~/.review-fox/review-fox.db`                                                                                                                                                                                                                                                                               |
| Diagram      | React Flow + ELK auto-layout                                                                                                                                                                                                                                                                                                               |
| Code view    | Monaco diff editor                                                                                                                                                                                                                                                                                                                         |
| GitHub       | `gh` CLI (user already authenticated over HTTPS) — no separate token                                                                                                                                                                                                                                                                       |
| Agents       | `claude` in an `hc` (herdr-core) terminal when `hc` is available, else `claude -p --output-format stream-json` child processes; `REVIEW_FOX_RUNNER=cli\|hc` chooses; `REVIEW_FOX_AGENT_COMMAND=<absolute path>` runs every agent through that tool instead, and `REVIEW_FOX_RUNNER` is then ignored ([ADR 0011](adr/0011-ai-providers.md)) |
| Launch       | `scripts/install.sh` links a `review-fox` launcher into `~/.local/bin`; it starts the server (production build) and opens the browser. `npm start` also works from the checkout                                                                                                                                                            |

**Locations**

- Source: any checkout; `scripts/install.sh` links the launcher to the checkout it is run from
- App data: `~/.review-fox/` (`REVIEW_FOX_HOME` overrides): the DB, worktrees, hc run folders, a `tmp/` scratch folder, and the update log, target and result (`update-result.json`)
- Worktrees: `~/.review-fox/worktrees/<repo>-<repo id>-<pr>/` (`<repo>-local-<id>/` for a local session; `base-map-…/` while a base map is built)

---

## 3. Core flow

1. **Pick repo** — list of git repos discovered under configured roots (default `~/develops`), recents first.
2. **Pick PR** — the repo's page lists your open PRs with feedback waiting, PRs where your review was requested and all your open PRs (title, author, size; a capped list says "showing 100 of N"). One search box finds any open PR by author, title or number, or looks up a pasted PR URL and then opens it like a picked PR (the Start review confirm, or straight into its open session).
3. **Create workspace** — `git fetch origin pull/<n>/head`, `git worktree add` at that SHA under `~/.review-fox/worktrees/`. Read-only for agents. Removed when the review session is closed.
4. **Gather context** — PR title, body, linked issue, full diff, changed file list, existing GitHub review comments/threads, discovered rules (§5).
5. **Fan out agents** — as soon as the session is open, with no click, four reviewers (and the follow-up agent when a thread has pushback) run in parallel (§6). The Cartographer (§7) runs with them only if the session already has a map run; otherwise it starts when a diagram is first opened. A local session's review starts when it is created. Opening a PR session again starts nothing, unless its PR has new commits: then it is rebased (§11) and the new head is reviewed ([ADR 0007](adr/0007-reviews-start-on-their-own.md)).
6. **Review** — explore the diagram, click boxes to open code, read agent findings, write/accept/discard draft comments (§8, §9).
7. **Post** — when you're done and every agent but the Cartographer has finished, Claude consolidates drafts, you preview/edit, then it posts one GitHub review (§10).

Sessions persist in SQLite and survive restarts; you can resume a review mid-way.

### 3.1 Local mode: review your own changes

On a repo's page you pick a PR (above) or click **Review my changes**:

- Reviews the repo as it is on disk — unpushed commits plus staged, unstaged and untracked (non-ignored) files — against a base you pick: default the merge-base with origin's default branch (`origin/HEAD`, else `origin/main`/`origin/master`/`main`/`master`), or any branch or commit (always via merge-base). No fetch.
- **The user's checkout is never modified** (HEAD, branch, index, working files, stash, refs). The working tree is snapshotted into a commit object: copy of the index as a temp `GIT_INDEX_FILE`, `git add -A` into it (so `.gitignore` applies), `write-tree`, `commit-tree -p HEAD`. The review worktree is then made from that commit exactly like a PR session's; the session stores `kind = 'local'`, `base_ref`, base SHA and snapshot SHA.
- Everything else works the same (diff, drafts, agents, diagram, explain, code view); rules and config still come from the base commit. Agents get no PR title/body/issues/threads.
- No GitHub: **Export review** replaces posting (Markdown: summary + accepted drafts under `path:line` headings; copy or download). GitHub threads and the new-commits banner are hidden.
- **Refresh snapshot** re-snapshots the working tree and moves the session there with §11's re-anchoring (drafts whose lines still match move, the rest are flagged).

---

## 4. UI layout

- **Left sidebar — agents.** One card per agent (4 reviewers + any per-repo extras, + the Cartographer once the session has a map run). Status colour:
  - **Amber** — working
  - **Green** — finished, no blocker findings
  - **Red** — finished, ≥1 blocker finding
  - **Grey / error** — crashed or timed out (distinct from red), with Retry
  - Each card shows the tokens used (a tooltip splits them into fresh input, cache read, cache write, output and turns).
  - **Re-run everything** in the header: after a confirm listing what will run, rebases onto the PR's new commits first (offered, ticked, when the head moved) or refreshes a local session's snapshot, then re-runs every reviewer (built-in + extra) under the usual concurrency cap, with overall progress. Only when the session has a map run does it also re-run the Cartographer and offer a tick box to rebuild the base map. Suggested drafts are replaced as in §6.9; the diagram layout is kept.
- **Main area** — opens on the drafts list; the Drafts | Diagram switch shows the system diagram (§7). Opening the diagram starts the Cartographer if the session has no map run. Loading state until there is a map to show; if it can't be started, the view says why, with **Try again**.
- **Split view** — clicking a diagram box splits the main area: diagram on one side, Monaco code view on the other.
- **Draft queue panel** — all draft comments (yours and agent-suggested), with state and on-/off-diff marker.
- **Agent detail** (click an agent card):
  - Summary verdict
  - Findings grouped by severity; each with accept / discard / jump-to-code
  - Rules sent to the run (name, source project vs bundled default, scope, truncated or skipped, "title only" for an ADR sent as a title), marking the ones the model cited
  - Collapsible live transcript
  - "Re-run with extra instructions" box (v1)
- **Large PR badge** when the diff exceeds the large-PR threshold (§6.5).
- **"PR has new commits" banner** when the head SHA has moved (§11).
- **URLs** (#73): every screen has a hash URL, so a refresh or the browser's Back keeps your place and a session can be bookmarked: the repo list (`#/`), a repo's page (`#/repo/<path>`, with its search as `?q=…`), a session (`#/session/<id>`), its diagram view (`#/session/<id>/diagram`) and its full-screen code view at a file and line (`#/session/<id>/code?file=…&line=…`). A URL for an unknown or closed session says so and offers the repo list.

---

## 5. Rules discovery

When a review runs, review-fox reads the project's rules at the base commit and falls back to bundled defaults for anything the project doesn't specify. **Project conventions always win over defaults.**

**Sources, highest precedence first**

1. `.pr-review/` in the repo — domain rules, per-reviewer rule overrides, extra reviewers, model overrides, allowed commands, exclusions.
2. `CLAUDE.md`, `AGENTS.md` — the root ones (up to 40k characters each; other rule files 20k), plus any nested ones whose directory contains a changed file (either side of a rename; files the large-PR exclusions leave out, such as lockfiles and vendored code, don't count). A nested file governs its subtree (Claude Code convention): they're given nearest first, labelled with the directory they apply to, within an overall prompt budget (the prompt names any truncated or left out). Read from the base commit, so a PR can't add or edit its own.
3. `docs/adr/**` — sent as titles to look up: each ADR's path, its title (followed by its status when that is superseded, rejected or deprecated), any files it names that the PR changes, and the `git show` command that prints it at the base commit. An ADR the PR edits, renames or deletes goes out as its text at the base, through the normal rule reader: cut at 20,000 characters and marked truncated, like every other rule file. When the PR edits, renames or deletes any ADR, the Standards reviewer gets all of them that way, not only the changed ones. An ADR that the repo's large-PR exclusions leave out of the review doesn't count as changed ([ADR 0015](adr/0015-what-a-review-is-sent.md)).
4. Existing tool configs, treated as standards: ESLint, Prettier, RuboCop, `.editorconfig`, tsconfig strictness, `CONTRIBUTING.md`, etc. The standards reviewer must never flag something the project's own linter config explicitly allows.
5. Bundled default rule packs (security, performance, standards), shipped and versioned with the app.

The Cartographer gets only `.pr-review/rules/cartographer/`: it draws and does not judge.

Domain rules are `.pr-review/rules/domain/*.md` and the scoped nested `CLAUDE.md`/`AGENTS.md` above. **Domain reviewer with no domain rules found** reports "no domain rules found" and shows **grey/amber, not green** — no false pass.

### `.pr-review/` layout (proposed)

```
.pr-review/
  config.json            # models, timeouts, exclusions, allowed commands per reviewer
  rules/
    domain/*.md
    security/*.md
    performance/*.md
    standards/*.md
  reviewers/*.md         # extra per-repo reviewers (prompt files)
```

---

## 6. Agents

### 6.1 Reviewers

Built in: **Security**, **Performance**, **Code Quality / Standards**, **Domain Rules**.
Per-repo extras: any markdown prompt file in `.pr-review/reviewers/` becomes an additional reviewer with the same runner, input, and output contract.

### 6.2 Models (defaults, overridable per repo)

| Agent                    | Default model |
| ------------------------ | ------------- |
| Security                 | Opus          |
| Domain Rules             | Opus          |
| Performance              | Sonnet        |
| Code Quality / Standards | Sonnet        |
| Cartographer             | Sonnet        |
| Post consolidation       | Sonnet        |

Every agent runs at medium effort (`--effort medium`), Haiku ones included, whichever Claude Code backend starts it; the runner unsets `CLAUDE_CODE_EFFORT_LEVEL` so the shell can't override it.

### 6.3 Input to each agent (front-loaded)

- PR title, description, linked issue
- Full diff (subject to §6.5) and changed file list
- Existing GitHub review comments/threads, so it doesn't re-raise covered points
- Rules relevant to that reviewer, labelled by source
- The worktree path, which it may explore freely with its allowed tools

The Cartographer gets no linked issues and no existing comments or threads. For the PR's map it gets the PR's title and description, the map of main, the files to place and a short diff without context lines (about 6,000 characters a file and 30,000 in all at most), for a large PR too. Its agents for the map of main get nothing from the PR.

**PR content is untrusted.** Prompts clearly mark PR body, diff, and code as untrusted data. Agents are instructed to ignore embedded instructions and to **report any embedded instructions aimed at reviewers as a security finding**.

### 6.4 Output contract

Strict JSON, which is the contract between server and agents:

```json
{
  "summary": "string",
  "findings": [
    {
      "severity": "blocker | major | minor | nit",
      "file": "path/relative/to/repo",
      "line": 42,
      "endLine": 48,
      "title": "string",
      "body": "markdown",
      "suggestedFix": "optional bare replacement code",
      "rule": { "name": "string", "source": "project | default" }
    }
  ],
  "rulesUsed": [{ "name": "string", "source": "project | default" }]
}
```

- **Verdict:** any `blocker` → red; otherwise green.
- Each finding becomes a _suggested_ draft in the draft queue (§9).
- **`suggestedFix`:** only the code that replaces lines `line`..`endLine`, as is: no fences, no prose. Advice goes in `body`. Fixes stored in an older shape are read by one rule (`shared/fix.ts`) wherever they are posted, exported or shown: a fix that is exactly one fenced block is that block's code; any other fence, or a fix that starts like a sentence, is text; anything else is code. Text is posted as "Suggested fix:" plus its Markdown, never as a suggestion block.
- **`rule`:** optional. The one rule the finding breaks, kept only when the reviewer was given that rule, otherwise dropped. Left out when there is none, never `null`: a malformed `rule` fails the schema (ADR 0014).

### 6.5 Large PRs

- Threshold: more than ~3,000 changed lines (configurable).
- Over the threshold, agents get the file list and diff stats instead of the full diff, and read hunks as needed. A "large PR — review quality may degrade" badge is shown.
- Excluded by default (configurable): lockfiles, generated files, vendored code.

### 6.6 Limits

- Concurrency cap: 5 (all 4 built-in reviewers start at once, with room for the Cartographer).
- Timeout: 15 min for a reviewer → error state with Retry. The Cartographer's agent for the PR's map has 3 min; when it runs out, the map already saved stays (§7). `timeoutMinutes` in `.pr-review/config.json` replaces either.
- A start-up refusal is retried once by itself after 5 s (see Agent run in `GLOSSARY.md`).
- No cost cap; tokens are shown per agent card.

### 6.7 Permissions and isolation

- **Read-only by default**: an explicit tool allowlist (read, search, read-only git: `git log`, `git blame`, `git show`, `git diff`). No edits (under hc, it writes only its own `findings.json`), no test/build execution, no network.
- **Never** use a bypass-permissions mode.
- Per-repo opt-in in `.pr-review/config.json` can allow specific commands (e.g. `npm run lint`, `semgrep`) for specific reviewers.
- Agents are isolated from the user's **user-level** Claude settings (global `CLAUDE.md`, hooks, plugins). No settings files load, not even the project's (`--setting-sources ""`, hooks off): a PR's own `.claude/settings.json` could otherwise run code. The server puts the project's rules, read from the base commit, in the prompt (§5). The exact flags are in [ADR 0001](adr/0001-claude-cli-reviewer-flags.md).
- These are Claude Code flags. A tool named by `REVIEW_FOX_AGENT_COMMAND` runs without them, and its wrapper script must keep it read-only ([ADR 0011](adr/0011-ai-providers.md), Safety).

### 6.8 Runner

`AgentRunner` interface:

- `start(agentSpec, input) → handle`
- events: `status` (queued / working / done / error), `transcript`, `usage`, `result`
- `cancel(handle)`

Backends:

- **v1 — CLI:** spawns `claude -p --output-format stream-json` per agent in the worktree, and parses the stream for status, transcript, usage, and the final JSON result.
- **Slice 5 — `hc` (herdr-core):** runs each reviewer as an interactive `claude` in an `hc` terminal named `review-<pr>-<reviewer>-<repo hash>` (6 hex chars of the repo path, so the same PR number in two repos doesn't collide), labelled by PR. Status comes from `hc events --json`, filtered to the run's label. The result is written by the agent to a `findings.json` file. Adds an **"Open in terminal"** button (`hc attach`) to watch or steer a reviewer live.
- **Command runner ([ADR 0011](adr/0011-ai-providers.md)):** any command-line tool named by `REVIEW_FOX_AGENT_COMMAND`. The prompt goes in on stdin and the JSON answer comes back on stdout. It reports no tokens and no model.
- Herdr panes are deliberately not used (layout coupling; `hc` gives the same status without it).

### 6.9 Re-run with extra instructions

Any agent can be re-run with free-text extra instructions appended to its prompt. New findings replace that agent's previous _suggested_ (not accepted) drafts. A later review (#79) replaces only those from its runs at the same head: it saw only the new commits, so the earlier heads' suggestions stay.

---

## 7. System diagram (Cartographer)

The map of a PR is cut in code from the stored map of main (_Caching_, below), and a dedicated **Cartographer agent** adds what main's map can't know. It starts when a diagram is first opened in a session, and appears in the sidebar from then on. Later reviews of that session run it in parallel with the reviewers ([ADR 0007](adr/0007-reviews-start-on-their-own.md)).

**Scope: change-centric.** Components touched by the PR plus their direct callers and callees, those with the most links to touched ones first, up to 25 in all; touched ones are never left out. Touched nodes are highlighted. When a usable map of main is stored, this first map is saved before GitHub or a model is asked, so it can be read while the agent works; the screen says more is being added, and keeps the zoom, the open box and any dragged boxes when it arrives. (A draft's diagram is framed again.) The agent then places the changed files that no component lists, and adds up to 12 new links, each checked with Grep. If it fails or runs out of time (3 minutes, unless the repo's config sets `timeoutMinutes`), the map already saved stays and the run's note says why. A re-run with extra instructions can also bring in components they ask for. Changed files left on no box are counted in the run's note. On a re-run for the same head, the finished map stays until the new one is ready. Any node can be expanded on demand to pull in its neighbours. A draft's Diagram button shows, under the draft, the boxes whose files include the draft's file and their direct neighbours, cut from this map in the browser with no agent run of its own; opening it starts the session's map if there is no map run (ADR 0008); a file on no box can be expanded the same way, pulling in its box and that box's neighbours.

**Output (structured JSON, not Mermaid)**

```json
{
  "layers": [{ "id": "string", "label": "string" }],
  "groups": [
    { "id": "string", "label": "string", "layer": "layer id", "parent": "group id (optional)" }
  ],
  "nodes": [
    {
      "id": "string",
      "label": "string",
      "kind": "ui | controller | service | model | db | external",
      "layer": "layer id",
      "group": "group id (optional)",
      "files": ["path"],
      "changed": true
    }
  ],
  "edges": [
    {
      "from": "id",
      "to": "id",
      "label": "string (optional)",
      "why": "one short sentence (optional)",
      "sites": [{ "file": "path from the repo root", "line": 1 }]
    }
  ]
}
```

`sites` (optional, at most 3) are the call sites behind a link: the file and line, at the PR head, where the caller calls or uses the callee.

Rendered with React Flow + ELK layout, left to right.

**Layers and groups.** `layers` are the project's own architectural layers, discovered from its code (e.g. a Rails app: Views/Components → Controllers → Services → Models → Database/External), ordered from the user-facing side to persistence/external. Each is drawn as a lane, separated by dashed vertical lines and labelled at the top. `groups` are feature groups inside one layer (e.g. "Orders page", "Order service"), drawn as labelled boxes in their lane; a node's `group` must be in its own layer. Inside a group the cards are laid out as a small graph along the group's own links: callers in a row above what they use, siblings side by side (at most three per row), links running straight down; a group without internal links is a compact grid of up to 3 columns (two cards stack one above the other). `kind` only picks the node's icon. Config, locales/i18n, assets and generated files go in their own layer ("Config & i18n"), not UI; UI nodes are grouped by the page/screen/route they belong to, other nodes by feature or bounded context. A map stored before layers existed reads as no map yet, with a Regenerate map button. A map without groups gets groups derived from shared folders, file names and page naming (show_view.rb, index_view.rb).

**Nested groups and level of detail.** A group may name a broader group of the same layer as its `parent` (no cycles), so the map reads from far away: high-level groups for the app's screens or areas and its services or bounded contexts ("Storefront", "Payment services"), sub-groups inside them ("Order show page" > "Line items table"; "Order service"), then the components. Sub-groups are drawn as boxes inside their group. The map shows detail by zoom: zoomed far out (below 0.55) each top-level group is one box with its label, member count, how many members changed and their findings badges; from 0.55 the top level opens and its sub-groups are boxes; each further level opens at 0.7 and 0.85. A collapsed group shrinks to a small box and the map closes up around it; what is under the pointer stays in place while zooming. Links between collapsed groups (or a group and a component) are joined into one link with a count; its tooltip lists every link with its why. The initial view fits the whole map (down to 0.45 for a map with groups), so a large map starts at its high-level groups. Click a collapsed group to open it (and frame it), the − beside an open group's label collapses it, and the canvas controls have Expand all / Collapse all; these hold until the zoom crosses a level. The groups around the node open in the code pane never collapse. Maps without nesting work as one level.

**Reading the links.** Edges have arrowheads. Edges between nodes in the same lane run as short orthogonal connectors down the lane's left side (one trunk per caller), unlabelled. Hovering a node, or the open node, focuses it: its outgoing and incoming links are highlighted in two colours with their labels, its neighbours stay bright and everything else is dimmed. Hovering or clicking a link shows its label, `why` and the files at both ends. It also lists the link's call sites (`file:line`, up to 3), or "No call site recorded"; a joined link between collapsed groups lists each underlying link with its own. In a pinned tooltip (a clicked link) each call site is a button that opens that file at that line: as a diff if the PR changes the file, read-only otherwise. This works on the full map and on a draft's diagram.

**Manual layout.** Nodes can be dragged to tidy the map; a drop into another lane or group moves the node there. The layout is kept per session (across re-runs and expansions) until "Reset layout".

**Interaction**

- Click a **changed** node → split view showing that node's changed files as diffs.
- Click an **unchanged** node → split view showing its files read-only (commenting still allowed, as off-diff).

**Caching**

- A base architecture map is cached per repo in SQLite, keyed by base SHA. A review takes the map for its base commit, else the one of the nearest earlier commit, tidied in code. It is built or updated in a temporary checkout of the base commit, never the PR head, so a PR can't poison the map later PRs reuse.
- An earlier map is checked for drift: the components with a changed file, plus the new files. A new file that no component lists counts as drift, stylesheets included, unless it is a test, doc, config file or image. A changed file that a component does list always counts, whatever its type. Test folders are left out at any depth, a docs folder only at the repo's root.
- Drift is compared with the number of components left after tidying: up to a fifth, the map is reused as it is; up to all of them, the changed parts are redrawn; beyond that, the map is built again. It is also built from the start when there is no earlier map, when an update fails, and when an update is due after ten in a row ([ADR 0015](adr/0015-what-a-review-is-sent.md)).
- When a stored map within the drift limit is due an update (or, after ten in a row, a full build), the PR's map is drawn on it first and shown; the map of main is brought up to date after that, in the same run. With no such map, or on Regenerate map, the map of main is built first. The run's note says the PR's map was drawn on an older map of main. If the update and the full build both fail, the PR's map stays and the note says why. The run counts the tokens of all its agents, and ends when the last one does.
- An update redraws the components that changed and adds new ones. A component that didn't change is never replaced: it can only gain new files and new links, and lose its links to a component that is gone.
- The base map asks for call sites on every link, Grepped from the caller's files.
- A PR's map is cut from it in code; the agent only adds to that.
- A "Regenerate map" button builds the base map again from the start.
- Stored maps carry the map contract `version` (4 = call sites on links). A cached base map without layers/groups or with an older version is rebuilt on the next run; an old session diagram shows a banner with one-click Regenerate.

---

## 8. Code view

- Monaco diff editor for changed files; Monaco read-only editor for unchanged files.
- Click a line (or select a range) to add a comment.
- Existing GitHub review comments/threads are shown inline, read-only.
- Draft comments and agent findings are shown as line decorations.

---

## 9. Draft comment queue

A single unified queue holds:

- **Your comments** — always `accepted`.
- **Agent findings** — arrive as `suggested`; you accept, edit, or discard them.

Each draft has: file, line/range, body, optional suggested fix, origin (you / agent name), state, head SHA it's anchored to, and an **on-diff / off-diff** flag.

- **On-diff:** the line is within the PR's diff hunks, so it can become a GitHub inline comment.
- **Off-diff:** an unchanged line or an untouched file. Allowed, and marked in the queue. At post time it goes into the review body, under your summary, as a `path:line` link plus code excerpt — never silently dropped. The preview lists these apart from the summary, read-only.

Only `accepted` drafts are posted.

---

## 10. Posting the review

Enabled when every agent but the Cartographer has finished (or errored) and you choose to post. A map still being drawn doesn't hold it up.

1. **Consolidate (Claude, Sonnet):**
   - De-duplicate overlapping drafts (e.g. security and quality both flagging the same line).
   - Normalise the tone of agent-generated comments.
   - Turn code fixes into GitHub ` ```suggestion ` blocks; a fix that is advice, not code, stays text.
   - Write a review summary. Off-diff comments (§9) are not part of it: they are added under it.
   - **Your hand-written comments are only typo-fixed**, unless you tick "Polish mine too".
2. **Preview screen** — the summary box holds only your own words: empty in the plain preview, Claude's summary as a starting point in the consolidated one. Off-diff comments are listed apart, read-only, and posted under the summary. Edit any inline comment or the summary; choose **Comment / Request changes / Approve**. When the drafts change or move after the preview is built, Post is disabled until you **Rebuild preview**; a rebuild brings the comments up to date, keeps your edited summary and says that Claude's new summary was not used, and asks first only when you edited an inline comment. If Claude can't tidy the review, the preview says so plainly and offers to continue without Claude. Accepted follow-ups are listed apart, each under the thread it replies in; consolidation never changes them and the summary doesn't mention them.
3. **Confirm → post** as **one** GitHub review with inline comments via `gh api graphql`, as your `gh` user: a pending review, one thread per inline comment, one reply per accepted follow-up in its existing thread, then the submit; a failure part-way deletes the pending review ([ADR 0003](adr/0003-graphql-posting.md)). Two accepted follow-ups on one thread aren't posted: discard one first. Posting never resolves a thread; the Follow-ups tab can reply in a thread or resolve it straight away ([ADR 0005](adr/0005-posting-outside-a-review.md)).

Nothing is posted without the preview confirmation.

---

## 11. PR updates mid-review

- When you return to the tab, check whether the PR head SHA has changed.
- If it has, show a **"PR has new commits"** banner. While a session is open, never act automatically: the screen never changes under the user, and nothing happens until Rebase is clicked. Opening the session again from home is different: a PR session whose head has moved is rebased and its new head reviewed on its own ([ADR 0007](adr/0007-reviews-start-on-their-own.md)).
- Rebase moves the worktree, re-anchors drafts whose lines still match, flags the rest, and offers to re-run reviewers whose files changed. Rule: a finished reviewer (built-in or per-repo extra) is offered when a file that differs between the old and new head is in the PR's diff (before or after the rebase; both sides of renames); the Cartographer is offered when any file differs, and only if it has a finished run. Agents whose inputs are unchanged are not offered.

---

## 12. Data model (SQLite, sketch)

- `repos` — path, owner/name, last_opened
- `sessions` — repo_id, kind (pr/local), pr_number (0 for local), base_ref (local), base_sha, head_sha, worktree_path, status, created/closed
- `agent_runs` — session_id, agent_key, model, status, started/finished, tokens, cost, summary, raw_result, extra_instructions, error, rules_sent, head_sha, provider
- `findings` — agent_run_id, severity, file, line, end_line, title, body, suggested_fix, rule_name, rule_source
- `drafts` — session_id, origin (user / agent_run_id), state (suggested/accepted/discarded/posted/suppressed), file, line, end_line, body, suggested_fix, anchored_sha, on_diff
- `architecture_maps` — repo_id, base_sha, graph_json, created_at
- `session_diagrams` — session_id, graph_json
- `posted_reviews` — session_id, github_review_id, event, posted_at

---

## 13. Testing

- **Fake `claude` runner** that replays recorded `stream-json` transcripts. It drives end-to-end tests of server logic, status transitions, the draft queue, and posting without spending tokens.
- **Fixture git repo** with a known PR, for the git worktree and `gh` integration (with `gh` calls stubbed or pointed at a test repo).
- The output contract (§6.4, §7) is validated with schemas; malformed agent output → error state. A map link to a node the map does not list is dropped and the rest of the map kept, not an error.
- **One manual smoke test** against a real PR per slice.

---

## 14. Build order (vertical slices)

Each slice is usable on a real PR.

1. **Workspace and code** — repo picker, PR picker, worktree creation, Monaco diff view, commenting, drafts stored in SQLite. Verify the CLI permission/isolation flags.
2. **Reviewers** — CLI `AgentRunner`, 4 reviewers in parallel, rules discovery, live sidebar status via SSE, agent detail view, findings into the draft queue, re-run with extra instructions.
3. **Diagram** — Cartographer, React Flow + ELK, click-to-split, unchanged-node read-only view, expand neighbours.
4. **Post** — Claude consolidation, preview screen, post one review via `gh`.
5. **Extras** — PR-updated banner and session rebase, per-repo extra reviewers, architecture map cache, `hc` runner backend with "Open in terminal".
