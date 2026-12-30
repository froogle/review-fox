# Agent instructions

review-fox: a local web app for reviewing PRs with Claude agents. Node.js server in `server/`
(Fastify, SQLite, run from source with `tsx`), React UI in `web/` (Vite), pure code both use in
`shared/`. Inside `server/` and `web/` there is one folder per feature. Domain terms: `GLOSSARY.md`.

## Done means green

A task is done when `npm run quality` passes: formatting, `tsc`, ESLint with zero warnings,
knip, dependency-cruiser, jscpd, tests with coverage thresholds, production build. Run it before
you report a task finished, and report its real result. Run `npm run format` and
`npm run lint` first: they catch the cheap failures before the slow steps.

UI changes are also seen: put before and after screenshots in the PR. Take them with
`npm run demo -- --shots <dir>`: it runs the app on made-up data, so the pictures are safe to post.
For layout, or a state that is hard to reach in the app (posting, a refused post), use a browser
check: `docs/engineering/STYLING.md`, "Browser checks".

## Before changing code, read

- **Placing code or adding a module**: `docs/engineering/ARCHITECTURE.md` (module map,
  dependency rules, "Adding a module"). Check "Shared pieces to reuse" there before writing a hook,
  widget or helper.
- **Writing code or tests**: `docs/engineering/ENGINEERING_STANDARDS.md` (TypeScript rules,
  untrusted JSON, errors, test helpers, suppression policy, dependencies).
- **UI work**: `docs/engineering/STYLING.md` (tokens, classes, Monaco setup).
- **Agent runner or reviewer isolation**: `docs/adr/`.

## Gotchas no config tells you

- Read inject responses as `res.json<T>()` with the server's own type; parse outside JSON to
  `unknown` and narrow (`server/infra/json.ts`); JSON the app wrote itself goes through `readStoredJson`.
- External commands go through the injected `Exec`; `process.env` is read only in
  `server/main.ts`; time comes from `now`.
- New migrations are appended to `server/infra/db.ts`; shipped ones are immutable.
- `typescript` is the TypeScript 6 API for tooling; type check with `npm run typecheck`, which runs TypeScript 7 (`typescript7`) by path because a bare `tsc` is TypeScript 6.
- A rule that fails is fixed in the code. A suppression needs a rule name, one line or one
  declaration of scope, and `-- reason`; new dependencies need the justification in
  ENGINEERING_STANDARDS.md.
