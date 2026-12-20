# Architecture

review-fox is a single-user, local web application: one Node.js process (Fastify, SQLite)
that drives `git`, `gh` and `claude`, and a React single-page UI it serves. The domain
vocabulary is in [GLOSSARY.md](../../GLOSSARY.md); decisions with lasting consequences are in
[docs/adr/](../adr/).

## Shape

```mermaid
flowchart LR
  subgraph browser[Browser bundle: web/]
    UI[React components] --> API[web/api.ts<br/>typed client]
  end
  subgraph node[Node process: server/]
    main[main.ts<br/>process startup] --> start[start.ts] --> app[app.ts<br/>composition root]
    app --> routes[routes/*<br/>HTTP + SSE]
    routes --> features[sessions/ · drafts/ · ask/<br/>settings/ · update/]
    routes --> review[review/<br/>plan · reviewers · rules · runs/]
    routes --> diagram[diagram/<br/>Cartographer · map]
    features --> review
    review --> diagram --> agents
    review --> agents[agents/<br/>runner backends]
    features --> infra[git/ · github/ · infra/]
    review --> infra
    agents --> infra
  end
  shared[shared/<br/>themes · errors · review · nodeFindings · fix]
  API -- "HTTP /api, SSE" --> routes
  API -. "import type" .-> features
  UI --> shared
  features --> shared
  agents --> ext[(claude · hc)]
  infra --> ext2[(git · gh · SQLite)]
```

**Style.** A modular monolith organised by feature, with the two runtimes as the top-level split.
Inside the server, dependencies point one way: routes → features → review → diagram → agents →
infrastructure. The exceptions are the session record and the drafts, which `review/`
and `diagram/` read too. There is no separate domain layer: the domain logic (re-anchoring drafts,
reviewer policy, plan resolution, the posting preview) is plain functions next to the feature
that owns it, which keeps an app of this size navigable without indirection.

**Why not `src/modules/<feature>/{domain,application,infrastructure}`.** The application is
about 24k lines of source with a single deployment and a single user. The feature boundaries that
matter are already visible as folders (`server/review/`, `server/drafts/`, `web/diagram/`, …), and the seams that make it testable (`Exec`, `SpawnAgent`, `AgentRunner`,
`GitHub`, `EditorGeometry`) exist. More layers would add files and import paths without isolating
anything that changes independently.

## Top-level folders

| Folder           | Runtime                                   | Responsibility                                                                                                                                                                                                                                                    |
| ---------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/`        | Node.js (run from source with `tsx`)      | HTTP API, sessions, agents, persistence                                                                                                                                                                                                                           |
| `web/`           | browser (bundled by Vite into `web/dist`) | the UI                                                                                                                                                                                                                                                            |
| `shared/`        | both                                      | pure code both runtimes use: the theme list, error helpers, the own-PR refusal message, the severities, which review findings land on which diagram node, the part of a map around one file, and whether a fix is blank. Imports nothing from `server/` or `web/` |
| `scripts/`       | Node.js, shell                            | install and update-to-a-release scripts, the release tag check, plus development scripts (dev server, contrast check, browser checks); shell scripts tested as subprocesses, Vite config in-process                                                               |
| `bin/`           | shell                                     | the `review-fox` launcher and its update loop                                                                                                                                                                                                                     |
| `test/fixtures/` | –                                         | recorded claude transcripts and diagram fixtures replayed by tests                                                                                                                                                                                                |
| `docs/`          | –                                         | ADRs, engineering docs, agent-skill docs, screenshots                                                                                                                                                                                                             |

## Server modules

| Module                                         | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Public interface                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `main.ts`                                      | Process startup: reads `process.env` and flags, picks the agent runner, starts the server, opens the browser, handles SIGINT/SIGTERM. The only reader of `process.env`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | –                                                                                             |
| `cliOptions.ts`                                | Flag/env/default precedence; reachable URLs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `parseOptions`, `reachableUrls`, `USAGE`                                                      |
| `start.ts`                                     | Binds the server and serves `web/dist`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `startServer`                                                                                 |
| `app.ts`                                       | Composition root: database, GitHub adapter, concurrency-capped runner, agent runs, session store, lifecycle hooks, the error handler; registers the route modules.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `buildApp(AppOptions)`                                                                        |
| `routes/`                                      | One module per feature (`repos`, `sessions`, `local`, `agents`, `diagram`, `code`, `drafts`, `posting`, `update`), each `register*Routes(app, RouteContext)`, except `update`, which takes its own deps (`UpdateCheck`, `Launcher`). Request schemas and status codes live here, nothing else; expected errors are answered in `app.ts` (Error handling, below). `routes/context.ts` holds the `RouteContext`, the shared param schemas and preHandlers, and the loaders that throw `NotFound`.                                                                                                                                                                                    | `register*Routes`                                                                             |
| `sessions/session.ts`                          | The session record (`Session`, `SessionStep`, `RebaseState`, `HeadResolver`), what a review is of, for prompts (`reviewSubject`), and its diff range (`sessionRange`, run in the main repo).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | types, `reviewSubject`, `sessionRange`                                                        |
| `sessions/sessionStore.ts`                     | The session store: every write to a session row (create, rebase, dismiss, close, recovery).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `SessionStore`, `getSession`, `listOpenSessions`                                              |
| `sessions/prSessions.ts`                       | PR mode: PR references, the PR head resolver.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `parsePrRef`, `prResolver`                                                                    |
| `sessions/runNames.ts`                         | The name a session's agent run has in the runner backend (the hc terminal), and the input every agent run in the session's worktree gets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `runName`, `agentInput`                                                                       |
| `sessions/localSessions.ts`                    | Local mode: working-tree snapshots, base refs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `localResolver`, `localBases`                                                                 |
| `sessions/rebase.ts`                           | Re-anchoring drafts onto a new head and the re-run offer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `planReanchor`, `moveDrafts`, `rebaseResult`                                                  |
| `drafts/drafts.ts`                             | Draft persistence and diff anchoring; `isPostable`, the one rule for which drafts go out with the review's comments (follow-ups are posted apart).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `addDraft`, `listDrafts`, `isPostable`, `span`, …                                             |
| `drafts/posting.ts`, `drafts/consolidation.ts` | The review preview, Claude consolidation, posting one review.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `renderPreview`, `postReview`, …                                                              |
| `drafts/exportMarkdown.ts`                     | A local session's postable drafts as Markdown (Export review).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `exportMarkdown`                                                                              |
| `ask/explain.ts`                               | Explain this code: prompt, spec, symbol check, cache.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |                                                                                               |
| `ask/nodeChat.ts`                              | Node chat: prompt (the node and its neighbourhood, fenced), spec, the turns kept per session and node.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |                                                                                               |
| `ask/prContext.ts`                             | What an agent is told about the PR: description and capped diff of some paths.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |                                                                                               |
| `review/`                                      | Reviewers on top of the runner: specs and output schema (`reviewers.ts`), extra reviewers, gathering the review context (`context.ts`), writing the prompt from it (`prompt.ts`), rules discovery (`rules.ts`, `default-rules/`), repo config (`config.ts`), the review plan (`plan.ts`) and the prompt overrides it reads (`promptOverrides.ts`), a reviewer run's duplicate check (`matching.ts`), pushback on the user's GitHub threads (`pushback.ts`) and the follow-up agent that answers it (`followUp.ts`), large-PR handling (`largePr.ts`), what a later review of a PR is given (`laterReview.ts`).                                                                     |                                                                                               |
| `review/runs/`                                 | Agent runs: starting, stopping and SSE fan-out (`agentRuns.ts`), driving one run (`runDriver.ts`, `reviewerRun.ts`, `cartographerRun.ts`, `followUpRun.ts`), reading runs back (`storedRuns.ts`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |                                                                                               |
| `diagram/`                                     | The map: the Cartographer (`cartographer.ts`), the map it returns (`diagram.ts`), the stored session diagram (`sessionDiagram.ts`), expanding a node (`expand.ts`) and the cached base map (`architectureMap.ts`). `review/runs/cartographerRun.ts` runs it.                                                                                                                                                                                                                                                                                                                                                                                                                       |                                                                                               |
| `settings/repos.ts`, `settings/settings.ts`    | Repo discovery under the scan roots; user settings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |                                                                                               |
| `update/version.ts`                            | The running version, from `package.json` in `appDir` (the review-fox checkout).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `readVersion`                                                                                 |
| `update/update.ts`                             | The update check: asks GitHub (`latestRelease`) for the latest release at startup (`checkUpdatesOnStart`) and when status is asked for and the last successful check is 24 hours old; failures are logged, the last good result stays. Compares versions with `infra/version.ts`. Honours Check for updates (off: no call) and the skipped version. Reads the launcher's update result at startup. Eligibility (a launcher-started Release install, checked with git) and `prepareApply` (refusals, tag fetch and check).                                                                                                                                                          | `UpdateCheck`, `UpdateStatus`, `UpdateResult`, `Launcher`, `ApplyRefused`, `ApplyFetchFailed` |
| `agents/`                                      | Running agents, knowing nothing about reviews: the `AgentRunner` seam (`runner.ts`), the shared run lifecycle (`runLifecycle.ts`), output checks (`agentOutput.ts`), reviewer isolation policy (`reviewerPolicy.ts`), the reader of claude's assistant and user messages (`claudeMessages.ts`), the `claude -p` backend (`cliRunner.ts`, ADR 0001), the hc backend (`hcRunner.ts`, `hcRun.ts`, `hcClaude.ts`, `hcTerminal.ts`, `sessionLog.ts`, `claudeTrust.ts`, ADR 0002; `serialQueue.ts` keeps their file reads and writes in order), backend choice, the concurrency cap (`limit.ts`), one-shot runs (`runOnce.ts`), the fence around untrusted text in prompts (`fence.ts`). | `AgentRunner`, `createCliRunner`, `createHcRunner`, `limitConcurrency`, `runOnce`, `fenced`   |
| `github/reviewThreads.ts`                      | Existing GitHub review threads, synced and stored, and which of them are the viewer's to answer; feedback waiting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `syncReviewThreads`, `getReviewThreads`, `reviewThreadList`, `feedbackWaiting`                |
| `github/github.ts`                             | The `GitHub` interface, its types and errors, and the repo rows it works on; `withSlugCache` also keeps the viewer's login for the life of the server. `FakeGitHub` stands in for it in tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `GitHub`, `withSlugCache`, `findRepo`, `knownRepo`                                            |
| `github/ghGitHub.ts`                           | The `GitHub` interface over the `gh` CLI, and the open-PR searches (GraphQL `search`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `ghGitHub`                                                                                    |
| `github/repoPrs.ts`                            | The repo page's lists: the viewer's PRs with feedback waiting and all of them (one call), and review requests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `repoPrs`                                                                                     |
| `github/threadQueries.ts`                      | Reads every review thread of a PR, page by page.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `readReviewThreads`                                                                           |
| `github/postPendingReview.ts`                  | Posts a review through a pending review (ADR 0003).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `postPendingReview`                                                                           |
| `github/ghJson.ts`                             | Checks gh's JSON field by field, and reads the error text of a failed gh call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `ghObject`, `ghString`, `ghErrorText`, …                                                      |
| `git/git.ts`                                   | Running git in a folder (output untrimmed) and reading a file at a commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `gitIn`, `fileAt`                                                                             |
| `git/worktrees.ts`                             | Moving a session worktree to a commit, removing one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `checkout`, `removeWorktree`                                                                  |
| `git/diff.ts`                                  | Changed files, hunks, file contents at the head, safe repo paths.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `listChangedFiles`, `getFileDiff`, `readHeadFile`, `isSafeRepoPath`                           |
| `infra/db.ts`                                  | SQLite connection and migrations (`PRAGMA user_version`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `openDb`, `Db`                                                                                |
| `infra/exec.ts`                                | The `Exec` / `SpawnDetached` seams for external commands, and the text of a failed one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `exec`, `spawnDetached`, `failedOutput`                                                       |
| `infra/json.ts`                                | Reading untrusted and stored JSON, type guards for it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `parseJson`, `parseJsonObject`, `isJsonObject`, `readStoredJson`                              |
| `infra/files.ts`                               | `pathExists`, the async stand-in for `existsSync`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `pathExists`                                                                                  |
| `infra/version.ts`                             | Release versions: the one pattern they are checked with, and which of two is newer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `RELEASE_VERSION`, `isNewer`                                                                  |
| `testing/`                                     | Test doubles and fixtures: real git repos with `refs/pull/<n>/head`, fake `claude`, `gh` and `hc`, and the app ready to call (`testApp`). Never imported by production code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |                                                                                               |

## Web modules

One folder per feature, with its stylesheet and tests beside the code. At the top are only the entry
points (`index.html`, `main.tsx`), `App.tsx` (which screen shows, read from and written to the URL
by `ui/route.ts`; it also holds the home lists and the settings, so they outlive a screen) and
`api.ts`.

| Folder               | What lives there                                                                                                                                                                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `home/`              | Everything before a session is open: the home screen (`Home`, its data in `useHome`), the repo list and its name filter (`fuzzy`), one repo's page (the PR lists and search, Review my changes), open session cards, creating or recreating a session's workspace.                                                                                        |
| `session/`           | The session screen's frame: `SessionView`, header, agents rail, the drafts list and the Comments \| Diagram switch (`ViewSwitch`), the rail's open state, width and key (`sessionPanels`), new-commits banner and rebase outcome, the local-session parts. It puts the features below together.                                                           |
| `agents/`            | Agent cards in the rail, agent detail and transcript, an agent's prompt, open in terminal, re-run everything.                                                                                                                                                                                                                                             |
| `code/`              | The code pane: tabs and file view (`CodePane`, `CodeFileView`), Monaco (`DiffEditor`, theme, languages), draft outlines and the draft margin, GitHub threads shown in the code.                                                                                                                                                                           |
| `diagram/`           | The change map: the session's map both views share (`sessionMap`), `SystemDiagram`, a draft's diagram (`DraftDiagram`), `DiagramCanvas` (lazy chunk, React Flow), its cards, badges and tips, and what the boxes share (`canvasContext`). `diagram/layout/` is the geometry, without React: ELK layout, lanes, groups, edges, level of detail, `mapView`. |
| `drafts/`            | Draft and finding cards, the draft queue, the Follow-ups tab, a GitHub review thread.                                                                                                                                                                                                                                                                     |
| `posting/`           | The post review dialog and its preview form.                                                                                                                                                                                                                                                                                                              |
| `ask/`               | Asking about the code: Explain (panel and editor widget) and node chat (the Chat tab).                                                                                                                                                                                                                                                                    |
| `settings/`          | The settings gear and panel: theme, text size, repo folders (`RepoFolders`, also on the home screen); the settings data (`useSettings`).                                                                                                                                                                                                                  |
| `update/`            | The update banner and the Updating dialog.                                                                                                                                                                                                                                                                                                                |
| `sessionState/`      | State the features of a session share: the current draft and code (`reviewFocus`), the drafts and their order (`draftQueue`), the SSE stream (`sessionEvents`), rebasing (`rebase`), which keys the shortcuts leave alone (`shortcuts`), reply boxes, the kept review preview (`keptPreview`), and wording that depends on PR or local.                   |
| `ui/`                | Widgets and hooks that know no feature; the list is in "Shared pieces to reuse", below.                                                                                                                                                                                                                                                                   |
| `styles/`            | `index.css` (every stylesheet, in cascade order), element defaults, shared classes, the colour themes and their contrast check.                                                                                                                                                                                                                           |
| `testing/`, `smoke/` | Test doubles, builders, setup and the providers a part of a session needs to render on its own; the pages the browser checks open.                                                                                                                                                                                                                        |

Imports go one way: `App` → `home/`, `session/` → the features → `sessionState/` → `ui/`. A feature
doesn't import another, except `drafts/` (its cards and threads) and `ask/`.
[MODULES.md](MODULES.md) describes behaviour that spans several modules, and
[STYLING.md](STYLING.md) the styling.

`web/api.ts` is the only module that talks to the server and the only one that imports from
`server/`, type-only, so the browser and server share one definition of every API shape and no
server code reaches the bundle.

### Shared pieces to reuse

Look here before writing one of these again.

**Web** (`web/ui/` unless a path is given):

| For                                              | Use                                                                                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A button that runs something and can fail        | `useAction(fn)` gives `{ pending, error, run }`; `run` never rejects, so show `error`                                                     |
| Loading one URL                                  | `useJson(url)`; it clears on a new URL or a reload, so not for a list kept while it reloads                                               |
| Only the newest request may land                 | `useLatest()`                                                                                                                             |
| The newest props in a subscription's callback    | React's `useEffectEvent`, not a ref that holds the callback                                                                               |
| Remembering something in this browser            | `readStored`, `writeStored`, `forgetStored`, `useStoredFlag` (`stored.ts`); they cope with blocked storage; `'session'` for this tab only |
| Loading, failed, in progress                     | `Skeleton`, `ErrorState`, `Spinner`, `Step`, `useElapsed`                                                                                 |
| An outline icon, a resizable panel, Markdown     | `Icon`, `useResizableWidth` + `ResizeHandle` (`resizable.tsx`), `Markdown`                                                                |
| The pixel fox, the app's name                    | `Fox` with a sprite from `shared/foxSprites.ts`, `Brand`                                                                                  |
| A path's last part, a motion check               | `baseName`, `prefersReducedMotion`                                                                                                        |
| A screen's URL                                   | `useRoute()`, `currentRoute` (`route.ts`); a `Route` names the screen, not its URL text                                                   |
| The session's events, the current draft and code | `useSessionEvents`, `useReviewFocus` (`web/sessionState/`); both throw without their provider                                             |
| A keyboard shortcut in a session                 | `keyIsTaken` first (`web/sessionState/shortcuts.ts`)                                                                                      |
| A warning before leaving with unsaved text       | `useBlockUnload(unsaved)` (`useBlockUnload.ts`) in the component that holds the text                                                      |

**Server:**

| For                                        | Use                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| A route about a session or a repo          | the param schemas and `require*` loaders in `routes/context.ts`        |
| A request that waits on an agent           | `runOnce` with `requestSignal`; `streamAgentReply` to stream its steps |
| The input of an agent in a session         | `agentInput` (`sessions/runNames.ts`)                                  |
| Untrusted text in a prompt                 | `fenced` (`agents/fence.ts`); a new tag is added to its list           |
| git output, a file at a commit             | `gitIn`, `fileAt` (`git/git.ts`)                                       |
| A session's diff range                     | `sessionRange` (`sessions/session.ts`)                                 |
| A repo's row that must exist               | `knownRepo` (`github/github.ts`); in a route, `requireRepo`            |
| JSON from outside, a failed command's text | the guards in `infra/json.ts`, `failedOutput` (`infra/exec.ts`)        |

The test helpers are in [ENGINEERING_STANDARDS.md](ENGINEERING_STANDARDS.md), "Tests".

## Dependency rules

Machine-checked by dependency-cruiser on every `npm run quality` (`.dependency-cruiser.cjs`):

1. No circular dependencies (type-only imports included).
2. Every import resolves; every imported package is declared in `package.json`.
3. No orphan source files.
4. Production code never imports tests, test doubles, fixtures or dev-only packages at runtime.
5. `shared/` imports neither `server/` nor `web/`.
6. `server/` never imports `web/`.
7. `web/` imports `server/` only from `web/api.ts`, and only types.
8. Inside the server, `infra/` imports no other server folder; `git/` and `github/` import only
   each other and `infra/`; `agents/` imports only `infra/`; `diagram/` never imports `review/`.
9. Only `server/app.ts` (and other route modules) import `server/routes/`.
10. Only process startup (`main.ts`, `start.ts`) and tests import the composition root.
11. Inside `web/`, `ui/` imports no feature, `sessionState/` imports only `ui/`, and the session's
    features don't import each other, except `drafts/` and `ask/`. Only `App.tsx` imports the
    `home/` and `session/` screens, and only `main.tsx` imports `App.tsx`.

### Adding a module

- **A server feature**: put its logic in the folder of the feature it belongs to, or a new
  `server/<feature>/`, taking `Db`, `Exec`, `GitHub` and `now` as parameters. Add its HTTP routes
  to the matching `server/routes/*.ts`, or a new `routes/<feature>.ts` registered in `buildApp`.
  Export the response types so `web/api.ts` can re-export them.
- **Code for both runtimes**: `shared/`, pure, no imports from either side.
- **A UI component**: `web/<feature>/<Name>.tsx` with its test beside it and its styles in that
  folder's stylesheet. State two features need goes in `web/sessionState/`, a widget that knows no
  feature in `web/ui/`.
- **A new external command**: through the injected `Exec`; add a fake to `server/testing/`.
- Run `npm run architecture`; if a rule fails, move the shared piece down rather than adding an
  exception.

`npm run architecture:graph` writes a Mermaid module graph to `reports/architecture.mmd`;
`npm run architecture:report` an HTML report of any violations.

## Runtime flows

**Starting.** `main.ts` parses flags and env, chooses the agent runner (`hc` when its server
answers, else `claude -p`), recovers hc runs a previous process left, and starts Fastify.
On `onReady` the session store resumes creations and rebases a restart interrupted.

**Reviewing a PR.** `POST /api/sessions` → `SessionStore.create` runs the head resolver
(fetch `refs/pull/<n>/head`, the base branch, merge-base) and adds a detached worktree, as
steps the UI polls. Once the session is open, the store starts its review (`AgentRuns.reviewOnOpen`,
ADR 0007): it resolves the review plan (agents, repo config and rules from the **base** commit)
and starts each agent through the capped runner, recording the head it reviews. Opening an open PR
session again rebases it first when GitHub reports a new head, then reviews that head (#77);
`AgentRuns` stores the runs and findings, turns findings into suggested drafts and streams
`run` / `transcript` events over SSE. The Cartographer's base map is cached per repo and base SHA.

**Posting.** `GET post-preview` builds a preview from the postable drafts (`isPostable`) and the
accepted follow-ups;
`POST consolidated-preview` asks a one-shot agent to merge them; `POST posted-reviews` posts one
review through `gh api` after the user confirms.

**Stopping.** SIGINT/SIGTERM closes Fastify: SSE streams end, agents are cancelled, the hc
runner waits for its terminals, folder trust and session logs to be cleaned up, then SQLite is
closed. Under the launcher, Ctrl-C reaches the server directly and a SIGTERM to the launcher is
forwarded to it.

**Updating.** The launcher (`bin/review-fox`) runs the server in a loop, with
`REVIEW_FOX_LAUNCHER=1`. When the server exits 75, the launcher reads the release tag from
`<home>/update-target` and runs `scripts/update.sh <tag>`. If that fails after moving HEAD, it
goes back to the previous commit (checkout, put back the `node_modules` update.sh set aside in
`.update-backup`, or `npm ci` when there is none, build). It writes
`<home>/update-result.json` and starts the server again with `--no-open`. Any other exit code
ends it. The server never installs or builds itself. Its side (Update & restart): `POST
/api/update/apply` refuses with 409 (agents running, not eligible, not the latest release) or
fetches the tags and checks the tag, answers 202, and then `requestRestart` (main.ts) writes
`<home>/update-target`, stops as on SIGTERM and exits 75. See ADR 0006.

## Configuration

Flags and environment variables are read once in `main.ts` and passed down as values
(`home`, `roots`, `host`, `port`, runner choice). User settings live in the `settings` table and
are re-read per request. Per-repo configuration (`.pr-review/`) is read from the base commit and
validated with ajv; an invalid file is an error shown in the UI, never silently ignored.

## Error handling

Expected failures are small `Error` subclasses. A route lets them through, and the one error
handler in `app.ts` answers `{ error: message }`: 400 for `BadPrRef`, `BadBase` and
`OverrideError`; 404 for `NotFound`, which the loaders in `routes/context.ts` throw
(`requireSession`, `requireOpenSession`, `requireRepo`, `requireSessionRepo`); 409 for
`RebaseConflict`, `ActiveRunError`, `ConfigError` and `DraftsChanged`. Anything else gets Fastify's
own answer (400 for a request its schema refuses, 500 for the rest).

A route catches an error itself only when its answer needs more than the message: a prefix (502 for
`GhPostError` and `AgentRunError`) or another body (`SettingsError`'s `field`, `ApplyRefused`'s
`reason`). `ApplyFetchFailed` (502) is also answered in its route, beside `ApplyRefused`.

Background work (session creation, rebases, agent runs) records failures on its row (`error`, a
failed step, an `error` run status) so the UI shows them, rather than throwing into a request.

## Security boundaries

- **Untrusted input**: request bodies (Fastify schemas), paths from requests (`isSafeRepoPath`),
  PR content and agent output (fenced in prompts, rendered without HTML), the outputs of `gh`,
  `hc` and `claude` (parsed to `unknown` and checked), `.pr-review/` files (from the base commit,
  validated).
- **Agents** run with a fixed tool allowlist, `dontAsk`, Claude Code's sandbox, no user settings,
  and a read-only worktree (ADR 0001, ADR 0002).
- **No authentication**: by design a single-user tool; `--host 127.0.0.1` keeps it local.

## Known trade-offs

- The server runs TypeScript from source with `tsx`; there is no server build step to verify
  beyond type checking.
- TypeScript 7 compiles; TypeScript 6's API serves the lint and analysis tools until the
  TypeScript 7 API ships (see ENGINEERING_STANDARDS.md, Dependencies).
