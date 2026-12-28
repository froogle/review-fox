// Architecture rules, enforced by `npm run architecture` (part of `npm run quality`).
// The architecture these rules encode is described in docs/engineering/ARCHITECTURE.md.
// This file is CommonJS because dependency-cruiser loads its config with require().

const TEST_CODE = String.raw`(^|/)[^/]+\.test\.tsx?$|^server/testing/|^web/testing/|^test/`;
const NOT_PRODUCTION = String.raw`${TEST_CODE}|^web/smoke/|^scripts/|\.config\.(js|ts|cjs)$|\.d\.ts$`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Modules must not depend on themselves through a cycle.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-unresolvable',
      severity: 'error',
      comment: 'Every import must resolve to a file or an installed package.',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-orphans',
      severity: 'error',
      comment: 'A source file nothing imports is dead code (entry points and tooling excepted).',
      from: {
        orphan: true,
        pathNot: [
          String.raw`\.d\.ts$`,
          String.raw`(^|/)[^/]+\.test\.tsx?$`,
          String.raw`\.config\.(js|ts|cjs)$`,
          String.raw`^\.dependency-cruiser\.cjs$`,
          '^scripts/',
          String.raw`^web/testing/testSetup\.ts$`,
          '^web/smoke/',
        ],
      },
      to: {},
    },
    {
      name: 'no-non-package-json',
      severity: 'error',
      comment: 'Imported packages must be declared in package.json.',
      from: {},
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'production-not-to-tests',
      severity: 'error',
      comment: 'Production code must not import tests, test doubles or fixtures.',
      from: { pathNot: NOT_PRODUCTION },
      to: { path: TEST_CODE },
    },
    {
      name: 'production-not-to-dev-dependencies',
      severity: 'error',
      comment:
        'Production code must not import development-only packages at runtime (type-only imports are erased).',
      from: { pathNot: NOT_PRODUCTION },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },

    // The two runtimes. web/ is a browser bundle, server/ is a Node process; shared/ is pure code both use.
    {
      name: 'shared-is-foundational',
      severity: 'error',
      comment: 'shared/ is used by server/ and web/ and must not depend on either.',
      from: { path: '^shared/' },
      to: { path: '^(server|web)/' },
    },
    {
      name: 'server-not-to-web',
      severity: 'error',
      comment: 'The server must not import browser code. Move code both need to shared/.',
      from: { path: '^server/' },
      to: { path: '^web/' },
    },
    {
      name: 'web-reaches-server-only-through-api',
      severity: 'error',
      comment:
        'The browser sees server types only through web/api.ts (the typed client), so no server code reaches the bundle.',
      from: { path: '^web/', pathNot: String.raw`^web/api\.ts$` },
      to: { path: '^server/' },
    },
    {
      name: 'web-api-imports-server-types-only',
      severity: 'error',
      comment: 'web/api.ts may import server types, never server values.',
      from: { path: String.raw`^web/api\.ts$` },
      to: { path: '^server/', dependencyTypesNot: ['type-only'] },
    },

    // Inside web/: App -> home and session -> the features -> sessionState -> ui.
    {
      name: 'web-ui-is-foundational',
      severity: 'error',
      comment: 'web/ui/ holds widgets any screen can use; it knows no feature.',
      from: { path: '^web/ui/', pathNot: TEST_CODE },
      to: { path: '^web/', pathNot: String.raw`^web/ui/|^web/api\.ts$` },
    },
    {
      name: 'web-session-state-below-features',
      severity: 'error',
      comment:
        'web/sessionState/ is what the features of a session share; it imports none of them.',
      from: { path: '^web/sessionState/', pathNot: TEST_CODE },
      to: { path: '^web/', pathNot: String.raw`^web/(sessionState|ui)/|^web/api\.ts$` },
    },
    {
      name: 'web-features-stay-apart',
      severity: 'error',
      comment:
        'A feature of the session screen does not import another, except drafts/ (cards and threads) and ask/ (Explain, Chat). Share through sessionState/ or ui/.',
      from: { path: '^web/(agents|ask|code|diagram|drafts|posting)/', pathNot: TEST_CODE },
      to: {
        path: '^web/(agents|code|diagram|home|posting|session|settings|update)/',
        pathNot: '^web/$1/',
      },
    },
    {
      name: 'shared-views-stay-headless',
      severity: 'error',
      comment:
        'web/views/ is embedded in other apps: nothing it reaches may use review-fox session state.',
      from: { path: '^web/views/', pathNot: TEST_CODE },
      to: { path: '^web/sessionState/', reachable: true },
    },
    {
      name: 'shared-views-import-api-types-only',
      severity: 'error',
      comment:
        'web/views/ takes its data as props: it uses web/api.ts types, never its HTTP client.',
      from: { path: '^web/views/', pathNot: TEST_CODE },
      to: { path: String.raw`^web/api\.ts$`, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'web-screens-are-used-by-app-only',
      severity: 'error',
      comment: 'web/home/ and web/session/ are whole screens: only App puts them together.',
      from: { path: '^web/([^/]+)/', pathNot: `${TEST_CODE}|^web/smoke/` },
      to: { path: '^web/(home|session)/', pathNot: '^web/$1/' },
    },
    {
      name: 'web-app-is-the-top',
      severity: 'error',
      comment: 'Only startup and tests import App.',
      from: { path: '^web/', pathNot: String.raw`^web/main\.tsx$|${TEST_CODE}` },
      to: { path: String.raw`^web/(App|main)\.tsx$` },
    },

    // Inside the server: the agent runner is infrastructure below the review features.
    {
      name: 'agents-below-review',
      severity: 'error',
      comment:
        'server/agents/ runs agents and knows nothing about reviews; server/review/ builds on it.',
      from: { path: '^server/agents/', pathNot: TEST_CODE },
      to: { path: '^server/', pathNot: '^server/(agents|infra)/' },
    },
    {
      name: 'server-foundations',
      severity: 'error',
      comment:
        'server/infra/, server/git/ and server/github/ are what the features are built on; they import no feature.',
      from: { path: '^server/(infra|git|github)/', pathNot: TEST_CODE },
      to: { path: '^server/', pathNot: '^server/(infra|git|github)/' },
    },
    {
      name: 'infra-is-the-bottom',
      severity: 'error',
      comment:
        'server/infra/ (database, commands, files, JSON) imports nothing else from the server.',
      from: { path: '^server/infra/', pathNot: TEST_CODE },
      to: { path: '^server/', pathNot: '^server/infra/' },
    },
    {
      name: 'diagram-below-review',
      severity: 'error',
      comment:
        'server/diagram/ is the map and the agents that draw it; server/review/ runs them, not the other way round.',
      from: { path: '^server/diagram/', pathNot: TEST_CODE },
      to: { path: '^server/review/' },
    },
    {
      name: 'review-reached-through-its-api',
      severity: 'error',
      comment:
        'Everything outside server/review/ starts and reads reviews through server/review/api.ts, as any other program would.',
      from: { path: '^(server|web)/', pathNot: `^server/review/|${TEST_CODE}` },
      to: { path: '^server/review/', pathNot: String.raw`^server/review/api\.ts$` },
    },
    {
      name: 'routes-are-the-top',
      severity: 'error',
      comment: 'Only the composition root (app.ts) and other routes may import route modules.',
      from: { path: '^server/', pathNot: String.raw`^server/(app|routes/.*)\.ts$|${TEST_CODE}` },
      to: { path: '^server/routes/' },
    },
    {
      name: 'composition-root-is-the-top',
      severity: 'error',
      comment: 'Nothing but process startup and tests imports the app composition root.',
      from: { path: '^server/', pathNot: String.raw`^server/(main|start)\.ts$|${TEST_CODE}` },
      to: { path: String.raw`^server/(app|main|start)\.ts$` },
    },
  ],
  options: {
    doNotFollow: { path: ['node_modules'] },
    exclude: { path: ['^web/dist/', '^coverage/', '^node_modules/'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types', 'typings'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.d.ts'],
    },
    // Vite's import suffixes (?worker, ?raw, ?url) resolve to the file before the query.
    reporterOptions: {
      dot: { collapsePattern: 'node_modules/(@[^/]+/[^/]+|[^/]+)' },
      archi: { collapsePattern: '^(server|web|shared)/[^/]+' },
    },
  },
};
