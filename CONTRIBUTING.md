# Contributing to review-fox

Thanks for your interest. Bug reports, ideas and pull requests are welcome.

- **Bugs and ideas**: open an [issue](https://github.com/froogle/review-fox/issues). For a bug,
  say what you did, what you expected and what happened, plus your OS, Node.js version and
  whether agents ran headless or under hc.
- **Security problems**: please don't open a public issue; see [SECURITY.md](SECURITY.md).
- **Pull requests**: for anything beyond a small fix, open an issue first so we can agree the
  approach. Keep a PR to one change, and make sure `npm run quality` passes (CI runs it on
  every PR). A PR may add a file whose path contains `.contract.` (such as a `*.contract.test.ts`)
  but never change, rename or remove one; CI's `Contract guard` check fails on such a PR. A PR that
  also edits its workflow (`.github/workflows/contract-guard.yml`) can get past it.
  `main` requires no approving review, so nothing forces a review of such an edit; reviewers
  treat any edit to that file as a change to the contract's protection (see
  [ADR 0009](docs/adr/0009-review-api.md)). `main` is protected: nobody can push to it
  directly, so changes go through a pull request; admins can bypass its rules only on a pull request.

## Development

Use the Node.js version in `.nvmrc` (any Node.js >= 22.20 works).

```sh
npm ci
npm start        # builds the UI, starts the server on port 4317 (all interfaces), opens the browser
npm run dev      # hot reload: Vite HMR on 127.0.0.1:4317 (HOST overrides), API under `tsx watch` on 127.0.0.1:4318 (API_PORT overrides; proxied)
npm run demo [-- --shots <dir> [--width <px>]]  # the app on made-up data in its own /tmp folder; --shots saves home, repo and session screenshots, then stops
npm test         # Vitest: server (node) + web (jsdom) projects
npm run quality  # the mandatory gate, also run by CI: everything below, in order
npm run smoke    # the browser checks, also run by CI: all below, in headless Chromium (CHROME=<binary>), saving screenshots
npm run smoke:monaco [-- <dir>]       # syntax colours + diff tinting in the editors
npm run smoke:post-review [-- <dir>]  # the post review form's layout, wide and narrow, normal and largest font; the stale-preview notices and Rebuild preview
npm run smoke:layout [-- <dir>]       # the session view's layout, at narrow widths and large text; the draft editor's box sizes (in the list and the code-view margin); the new-draft and reply boxes grow
npm run smoke:fox [-- <dir>]          # the pixel fox gallery at normal and 1.5× text: its room in a tile, the agent badges wide and narrow, the fox in the posting dialog
npm run smoke:call-sites [-- <dir>]   # a pinned link tooltip lists its call sites, uncovered and on screen, on the map and under a draft
npm run smoke:comment-box [-- <dir>]  # selecting lines in the editor: the ? / Comment bubble, the comment box near the bottom and beside long lines, adding a draft, Esc
npm run smoke:draft-chat [-- <dir>]   # a draft card's Code | Diagram row and its Chat thread, with the answer shown
npm run smoke:map-canvas [-- <dir>]   # the map canvas: links attach to cards, framing an open node, the zoom buttons above the legend and a disabled one that still looks disabled
npm run smoke:wrapped-lines [-- <dir>] # drafts on wrapped lines in five editors settle in place, thread scrolling, the selected row
npm run smoke:comment-feed [-- <dir>] # the shared views (ADR 0013) fed recorded comments on a page with its own styles, in two themes: the cards, fold, "Reviewing…" and map badge, and that the parent page keeps its own colours and fonts
```

`npm run quality` fails on the first problem and never changes files. Its steps, each runnable
on its own:

| Script                                | Checks                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `format:check` (`format` fixes)       | Prettier formatting                                                        |
| `typecheck`                           | TypeScript 7 `tsc` with the strict options in `tsconfig.json`              |
| `lint` (`lint:fix` fixes what it can) | ESLint, zero warnings (`eslint.config.js`)                                 |
| `deadcode`                            | knip: unused files, exports and dependencies                               |
| `architecture`                        | dependency-cruiser: cycles and the boundaries in `.dependency-cruiser.cjs` |
| `duplication`                         | jscpd, at most 3% duplicated source                                        |
| `test:coverage`                       | the test suite with coverage thresholds (`vitest.config.ts`)               |
| `build`                               | the production UI build                                                    |

Also: `npm run lint:advisory` (complexity and size metrics, not blocking),
`npm run audit:security` (`npm audit`, also a CI job), `npm run validate:release` (quality plus
audit), `npm run architecture:graph` (a Mermaid module graph in `reports/`).

## Cutting a release

Versions are semver `X.Y.Z` with no prerelease suffix (no `-rc.1`); releases are tagged `vX.Y.Z`.
On an up-to-date `main` with a clean tree (pushing to `main` directly needs the maintainer's
ruleset bypass):

```sh
npm version minor            # or patch / major: bumps package.json and package-lock.json, commits, tags vX.Y.Z
git push origin main --follow-tags
```

Pushing the tag runs the release workflow (`.github/workflows/release.yml`). On Node.js 22.20.0
and 26 it checks the tag with `scripts/checkReleaseTag.sh` (the tag is `v` + the `package.json`
version at that commit, has no prerelease suffix, and is on `main`), then runs
`npm run validate:release`. Only if all of that passes does it publish a GitHub Release with
generated notes. A tag that fails gets no release: fix the problem and cut the next version.

## Conventions

- **Tests**: `*.test.ts` under `server/`, `shared/` and `scripts/` run in node; `*.test.tsx` under `web/` run in jsdom. How each kind of test reaches the server, git and the agents is in [ENGINEERING_STANDARDS.md](docs/engineering/ENGINEERING_STANDARDS.md#tests).
- **Migrations**: append a SQL string to `migrations` in `server/infra/db.ts`. Applied in order, tracked by `PRAGMA user_version`. Never edit a shipped one.
- **External commands**: take an `Exec` (from `server/infra/exec.ts`) as a dependency, never call `child_process` directly, so tests can pass a stub.
- **Config/time**: pass `home`, `roots`, `now` into `buildApp`; don't read env or the clock inside modules.
- **Everything else** (TypeScript rules, untrusted data, errors, suppressions, dependencies): [docs/engineering/ENGINEERING_STANDARDS.md](docs/engineering/ENGINEERING_STANDARDS.md).

## Where things are documented

| Document                                                                               | What it covers                                                                  |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [docs/engineering/ARCHITECTURE.md](docs/engineering/ARCHITECTURE.md)                   | the shape of the app, dependency rules, adding a module, shared pieces to reuse |
| [docs/engineering/MODULES.md](docs/engineering/MODULES.md)                             | behaviour that spans several files                                              |
| [docs/engineering/STYLING.md](docs/engineering/STYLING.md)                             | UI tokens, classes, themes and Monaco setup                                     |
| [docs/engineering/ENGINEERING_STANDARDS.md](docs/engineering/ENGINEERING_STANDARDS.md) | TypeScript rules, untrusted data, errors, tests, suppressions                   |
| [GLOSSARY.md](GLOSSARY.md)                                                             | the domain vocabulary; use its terms in names                                   |
| [docs/adr/](docs/adr/)                                                                 | decisions with lasting consequences                                             |
| [docs/SPEC.md](docs/SPEC.md)                                                           | the original product specification                                              |
| [AGENTS.md](AGENTS.md)                                                                 | instructions for coding agents working on this repo                             |
