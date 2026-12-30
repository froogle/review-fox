# ADR 0011: Reviews run on a chosen provider

- Status: accepted
- Date: 2026-12-28

## Context

review-fox should be embeddable and extensible: a program that brings it in should be able to choose what answers a review, not only take Claude Code. Every agent (reviewers, Cartographer, follow-up, the matching phase, the one-shots) already runs through one seam, `AgentRunner` (`server/agents/runner.ts`), and each runner has a `provider` name that is stored on `agent_runs.provider` and comes back as a comment's `source.provider` (ADR 0009). But the runner was fixed for the whole app: `createReviewApi` required one, `server/main.ts` chose Claude Code for it, and nothing let one review run on something else. The only other way to answer was a second Claude Code backend, hc (ADR 0002).

## Decision

- **A provider is what answers, not how it is reached.** hc and `claude -p` are two backends for one provider, `claude-code`. Turned down: making hc its own provider, which would split one tool's results under two names.
- **The runner is optional, and Claude Code is the default.** `ReviewApiOptions.runner` may be left out. Then `createReviewApi` runs Claude Code through `claude -p` (`claudeCodeRunner`, `server/agents/claudeCodeRunner.ts`), started with `ReviewApiOptions.env`. `env` is required in that case (pass `process.env`): `claude` needs `PATH`, and the review layer never reads `process.env` itself. Given neither `runner` nor `env`, `createReviewApi` throws, so a missing default fails at once instead of on every review. Turned down: hc as the default, because it needs an async probe and a `close()` on shutdown, which stay `main.ts`'s job; making `createReviewApi` async to do that probe, which would break the frozen contract's sync call; and letting a review-layer file read the environment. This departs from ADR 0009's point 2, which expected the default to be `main.ts`'s `chooseRunner` choice: the default is `claude -p` only.
- **More providers, picked per start.** `ReviewApiOptions.providers` takes more runners, each named by its `provider`. A runner there with no name, or two with the same name (the default runner included), makes `createReviewApi` throw. `startReview`, `rerunAll` and `startAgent` take an optional `provider` (`ReviewStartOptions`); left out, the default runner answers. An unknown name throws `UnknownProvider` (`No provider named "<name>"`) before anything is stored, so no run row and no listener is left behind. A follow-up started by a review runs on the review's provider. Each provider gets its own concurrency cap of 5 and its own start-up retry. Turned down: one shared cap, since a provider reached over a network has no reason to queue behind local processes.
- **A runner can say which model it runs.** `AgentRunner.modelFor?(spec)` returns the model the runner will really run for a spec, or null when it cannot tell. The run records that in place of the spec's Claude alias; a runner without `modelFor` records `spec.model` as before. A null model is stored as `''` (`agent_runs.model` is `NOT NULL`) and read back as `null`.
- **The command runner runs any installed command-line tool.** `toolRunner` (`server/agents/commandRunner.ts`) is a generic backend:
  - The prompt goes in on stdin: the system prompt, the prompt, then "Answer with only one JSON object that matches this JSON Schema:" and the schema.
  - The answer is read from stdout: the whole of it, trimmed, as a JSON object; otherwise the last fenced code block, read as a JSON object. A fence line starts at the beginning of its line and holds only the fence, ` ``` `, with a language word allowed on the opening one; whitespace at the end of a fence line, a `\r` included, is ignored. A JSON array, string, number or other value that is not an object is refused like text that is not JSON. A tool that prints anything besides the answer, progress lines included, must put its answer in a fenced block at the end: bare JSON after other text is not read. Anything else fails with `The tool's answer is not JSON`. The answer is then checked against the schema.
  - Only the last 1,048,576 characters of stdout are kept, counted on the decoded text, not in bytes, which is enough because the answer comes at the end. The run's transcript gets one text entry holding the last 65,536 characters of stdout, with `[truncated]` on its own line at the start when shortened, so a malformed answer can be seen.
  - Exit code 0 means an answer is there to read. Any other exit, or a signal, fails the run with the last lines of stderr.
  - The tool reports no usage and no model, so its comments have tokens `'unknown'` and model `null` (`modelFor` returns null).
  - Its provider name is the `provider` option when given, else the basename of the program (`/x/fakeTool.mjs` gives `fakeTool.mjs`). The program must be an absolute path, so it is never looked up on `PATH`. Only the built-in Claude Code runners may be named `claude-code`, in any letter case and with surrounding spaces ignored: a tool or a passed-in runner with that name is refused.
- **The app names a tool with `REVIEW_FOX_AGENT_COMMAND`.** Set, `server/main.ts` runs every agent through that command (`commandRunnerFromEnv`) and does not choose between hc and `claude -p`, so `REVIEW_FOX_RUNNER` is ignored. The value, trimmed, must be the absolute path of one executable with no whitespace anywhere in it, so it takes no arguments and a path with a space is refused; anything else stops the server at start-up with `REVIEW_FOX_AGENT_COMMAND must be the absolute path of one executable; put arguments in a wrapper script`. It is started with no arguments, because a relative argument would resolve in its working folder, a checkout of the PR, and without a shell, so `~` and `$HOME` are not expanded. Flags, quoting, pipes and extra setup go in a wrapper script. `REVIEW_FOX_AGENT_NAME` sets the provider name stored on comments, for when the command is a wrapper script. Unset, nothing changes.
- **A new contract.** `server/review/providers.contract.test.ts` pins this beside the frozen `api.contract.test.ts` (ADR 0009), which is not edited: `UnknownProvider` is exported; the options take `env` in place of a runner, and named providers; given `env` and no runner, the runner is Claude Code; given neither, `createReviewApi` throws; each start method on a named provider gives comments that name it, and refuses a name it was not given; a comment from a runner that cannot tell its model has model `null`. The Contract guard covers it like the others (ADR 0009 says what that does and does not stop). It leans on `openReviewSession` from `server/testing/reviewApi.contract.fixtures.ts` and `collect` from `server/testing/fixtures.ts`, and through those on the helpers ADR 0009 lists; it adds none of its own.

## Safety

Other tools run with no isolation from review-fox. The read-only flags of ADR 0001, the start-up check and `allowedCommands` are Claude Code flags; review-fox cannot hold an arbitrary tool to them. A tool named in `REVIEW_FOX_AGENT_COMMAND` runs in a checkout of the PR (for the Cartographer's base map, of its base commit) with the server's whole environment except `PATH`, which keeps only absolute entries, and the PR can carry config files the tool reads from that checkout. The user who names the tool is responsible for a wrapper script that gives it flags that keep it read-only and make it ignore project config.

The tool's `PATH` keeps only the absolute entries of the server's `PATH`, so an empty, `.` or other relative entry cannot find a file in the checkout; when none is left it becomes `/usr/bin:/bin`, never empty. An environment with no `PATH` is passed unchanged.

The absolute-path rule covers only the program review-fox starts. It does not cover:

- What the wrapper does. It runs in a checkout of the PR (for the Cartographer's base map, of its base commit), so a relative path, a version-manager shim (asdf, mise and pyenv read `.tool-versions` or `.python-version` from the working folder) or a runtime that reads config there (bun, tsx, deno, `uv run`, `npx`) picks up files the PR can supply. The wrapper should use absolute paths for everything, the interpreter included.
- A `#!/usr/bin/env` shebang, in the wrapper or in the tool it runs, which is still a `PATH` lookup: a version-manager shim on `PATH` reads the PR's version files. Give the wrapper a fixed shebang (`#!/bin/sh`) and call the tool through its interpreter's absolute path.
- The tool's own project config, which it may read from the checkout unless its flags stop it.
- Any variable but `PATH`. Only `PATH` is cleaned; other path and preload variables in the server's environment (`PYTHONPATH`, `NODE_PATH`, `LD_LIBRARY_PATH`, `LD_PRELOAD`, `PERL5LIB`, `RUBYLIB`, `CLASSPATH`) are passed as they are, so a relative entry in one of them (and, in most, an empty one) resolves in the tool's working folder, the PR's checkout. Set `PYTHONPATH`, `NODE_PATH`, `PERL5LIB`, `RUBYLIB` and `CLASSPATH` in the wrapper script. `LD_PRELOAD` and `LD_LIBRARY_PATH` must have no empty or relative entry in the server's own environment: the system loader reads them before the wrapper's first line runs, so the wrapper cannot clean them.

## Consequences

- A caller can leave out the runner and get Claude Code, add more providers, and run one review, rerun or agent on any of them. review-fox's own server still has one runner.
- The command runner ignores the spec's model: every agent run through a tool, the matching phase and the one-shots included, uses the tool's own default model.
- A tool that can't run git sees ADRs as titles only, plus the text of ADRs the PR edits, renames or deletes, because the rest are read with `git show` (ADR 0015).
- Comments from a tool have no token count and no model. The web app does not show the model.
- `reviewOnOpen` and the one-shots (explain, chat, consolidation, expand) always use the default runner; the routes and the web app offer no choice of provider.
- `toolRunner` is not exported from `server/review/api.ts`. An embedder passes any `AgentRunner`; the command runner is the app's way to name a tool.

## Later

- Picking a provider over HTTP or in the web app. Worth it once the app itself has more than one provider configured.
- A small protocol for the command runner to report usage and model, for example a JSON line on stderr. Worth it when a tool people use can report them.
- Passing the spec's model to the tool.
- One shared concurrency cap across providers that run on the same machine, if two local providers ever run at once.
- A provider reached over an API mapping `opus`, `sonnet` and `haiku` to its own models: `modelFor` is where it reports the real name. The spec aliases stay Claude names.
- `GET /api/runner` and the Agents rail never name the provider. The rail's "Headless agents · hc unavailable" note shows only when hc was wanted and `claude -p` stood in for it; with a tool set, `main.ts` never chooses between the two, so they say nothing about the runner and a user cannot see which provider runs. They could name it.
- The matching phase's model is still not recorded (ADR 0009, point 5).
