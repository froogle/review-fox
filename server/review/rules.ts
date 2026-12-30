import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { gitIn } from '../git/git';
import type { Exec } from '../infra/exec';

// Rules discovery (spec §5). Everything is read from the BASE commit, never the PR head or
// worktree, so a PR can't rewrite its own rules (ADR 0001).

// Precedence tiers, highest first.
export type RuleTier = 'pr-review' | 'agents' | 'adr' | 'tool-config' | 'default';

export interface Rule {
  name: string; // repo path for project rules, `default/<reviewer>/<concern>.md` for bundled ones
  source: 'project' | 'default';
  tier: RuleTier;
  content: string;
  scope?: string; // nested AGENTS.md/CLAUDE.md: the directory it governs, e.g. `app/models/`
  truncated?: boolean;
  fullTextAt?: string;
}

export interface ReviewerRules {
  rules: Rule[]; // highest precedence first
  missing: string | null; // set when the reviewer has nothing to review against ("No domain rules found")
  skipped: string[]; // nested AGENTS.md/CLAUDE.md left out to keep the prompt bounded
}

export interface DiscoveredRules {
  forReviewer(key: string): ReviewerRules;
}

const FILE_MAX_CHARS = 20_000;
const ROOT_MAX_CHARS = 40_000; // root AGENTS.md / CLAUDE.md: the main project rules, often long
const NESTED_BUDGET = 50_000; // all scoped nested AGENTS.md/CLAUDE.md together
const TRUNCATED = '\n[truncated]\n';

const AGENT_FILES = ['CLAUDE.md', 'AGENTS.md'];
// First line is the card label; the rest says where domain rules are looked for.
const NO_DOMAIN_RULES =
  'No domain rules found.\n\nAdd `.pr-review/rules/domain/*.md`, or an `AGENTS.md` / `CLAUDE.md` in a directory containing the changed files.';
// Tool configs, matched by file name anywhere in the tree. Standards reviewer only.
const TOOL_CONFIG = [
  /^\.eslintrc(?:$|\..)/, // `.eslintrc` or `.eslintrc.<ext>`
  /^eslint\.config\.\w+$/,
  /^\.prettierrc(?:$|\..)/,
  /^prettier\.config\.\w+$/,
  /^\.rubocop\.yml$/,
  /^\.editorconfig$/,
  /^tsconfig(?:\.json|\..+\.json)$/,
  /^CONTRIBUTING\.md$/,
];

// Bundled packs: server/review/default-rules/<reviewer>/<concern>.md, shipped with the app.
const DEFAULTS_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'default-rules');
// Read once, when the module loads.
const DEFAULTS: Record<string, Rule[]> = Object.fromEntries(
  await Promise.all(
    (await readdir(DEFAULTS_DIR)).map(async (key) => {
      const files = (await readdir(join(DEFAULTS_DIR, key)))
        .filter((f) => f.endsWith('.md'))
        .toSorted((a, b) => Number(a > b) - Number(a < b));
      const rules = await Promise.all(
        files.map(async (f) => ({
          name: `default/${key}/${f}`,
          source: 'default' as const,
          tier: 'default' as const,
          content: await readFile(join(DEFAULTS_DIR, key, f), 'utf8'),
        })),
      );
      return [key, rules] as const;
    }),
  ),
);

// The folder a repo path is in, with its trailing slash; '' at the root.
export const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/') + 1);

// A nested AGENTS.md/CLAUDE.md governs its directory subtree (Claude Code convention). Only those
// above a changed file are used, nearest (deepest) first. `changedPaths` should include both sides
// of a rename.
const depthOf = (p: string) => p.split('/').length;

function scopedAgentFiles(paths: string[], changedPaths: string[]): string[] {
  return paths
    .filter((p) => p.includes('/') && AGENT_FILES.includes(basename(p)))
    .filter((p) => changedPaths.some((c) => c.startsWith(dirOf(p))))
    .toSorted((a, b) => {
      const deeper = depthOf(b) - depthOf(a);
      return deeper === 0 ? a.localeCompare(b) : deeper;
    });
}

// Reads rule files at the base commit: whole, or cut to their size limit (larger for the root
// agent files).
function ruleReader(
  git: (...args: string[]) => Promise<string>,
  baseSha: string,
): (tier: RuleTier, selected: string[]) => Promise<Rule[]> {
  const show = async (path: string) => {
    const text = await git('show', `${baseSha}:${path}`);
    const max = AGENT_FILES.includes(path) ? ROOT_MAX_CHARS : FILE_MAX_CHARS;
    return text.length > max
      ? { content: `${text.slice(0, max)}${TRUNCATED}`, truncated: true }
      : { content: text };
  };
  return async (tier, selected) =>
    Promise.all(
      selected.map(async (name) => ({
        name,
        source: 'project' as const,
        tier,
        ...(await show(name)),
      })),
    );
}

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;
const CODE_BLOCK = /^ *(```|~~~)[\s\S]*?^ *\1/gm;
const HEADING = /^#{1,6}[ \t]+(\S.*)$/m;
const BULLET = /^[-*] +/gm;
const STATUS_HEADING = /^#{1,6} +status[ \t]*\r?\n\s*/gim;
const STATUS_LINE = /^status:[ \t]*(\S.*)$/im;
const IN_QUOTES = /^(["'])(.*)\1$/;
const NO_LONGER_APPLIES = /^(?:super[sc]eded|rejected|deprecated)\b/i;

function adrTitle(path: string, text: string): string {
  const prose = text.replace(FRONT_MATTER, '');
  return HEADING.exec(prose)?.[1]?.trim() ?? basename(path);
}

function adrStatus(text: string): string {
  const plainText = text
    .replaceAll('**', '')
    .replaceAll(BULLET, '')
    .replaceAll(STATUS_HEADING, 'Status: ');
  const status = STATUS_LINE.exec(plainText)?.[1]?.trim() ?? '';
  return status.replace(IN_QUOTES, '$2');
}

function shellQuoted(text: string): string {
  const escaped = text.replaceAll("'", String.raw`'\''`);
  return `'${escaped}'`;
}

const ENDS_INSIDE_A_PATH = /[\w./-]$/;
const STARTS_INSIDE_A_PATH = /^\.?[\w/-]/;

function namesPath(text: string, path: string): boolean {
  const textAroundPath = text.split(path);
  return textAroundPath.some((before, i) => {
    const after = textAroundPath[i + 1];
    if (after === undefined) return false;
    return !ENDS_INSIDE_A_PATH.test(before) && !STARTS_INSIDE_A_PATH.test(after);
  });
}

function adrToLookUp(path: string, text: string, baseSha: string, changedPaths: string[]): Rule {
  const withoutCode = text.replaceAll(CODE_BLOCK, '');
  const title = adrTitle(path, withoutCode);
  const status = adrStatus(withoutCode);
  const titleLine = NO_LONGER_APPLIES.test(status) ? `${title} (${status})` : title;
  const fileAtBase = shellQuoted(`${baseSha}:${path}`);
  const named = changedPaths.filter((changed) => namesPath(text, changed));
  const namedLine = named.length > 0 ? `Names files this PR changes: ${named.join(', ')}\n` : '';
  return {
    name: path,
    source: 'project',
    tier: 'adr',
    content: `${titleLine}\n${namedLine}(title only; read the full text with: git show ${fileAtBase})`,
    fullTextAt: baseSha,
  };
}

// Nested agent files, nearest first, scoped to their folder within the shared budget: when it
// runs out it's the broadest ones that are cut, then skipped.
function withinBudget(agentFiles: Rule[]): { scoped: Rule[]; skipped: string[] } {
  const scoped: Rule[] = [];
  const skipped: string[] = [];
  let left = NESTED_BUDGET;
  for (const r of agentFiles) {
    const scope = dirOf(r.name);
    if (left <= 0) skipped.push(r.name);
    else if (r.content.length <= left) scoped.push({ ...r, scope });
    else
      scoped.push({
        ...r,
        scope,
        truncated: true,
        content: `${r.content.slice(0, left)}${TRUNCATED}`,
      });
    left -= r.content.length;
  }
  return { scoped, skipped };
}

// A reviewer's project rules (`.pr-review/rules/<key>/`) and the bundled defaults for it. A project
// rule with the same concern (file name) as a bundled one replaces it.
function ownRules(key: string, prReview: Rule[]): { own: Rule[]; defaults: Rule[] } {
  const own = prReview.filter((r) => r.name.startsWith(`.pr-review/rules/${key}/`));
  const overridden = new Set(own.map((r) => basename(r.name)));
  const defaults = (DEFAULTS[key] ?? []).filter((r) => !overridden.has(basename(r.name)));
  return { own, defaults };
}

export async function discoverRules(
  exec: Exec,
  cwd: string,
  baseSha: string,
  changedPaths: string[] = [],
): Promise<DiscoveredRules> {
  const git = gitIn(exec, cwd);
  const paths = (await git('ls-tree', '-r', '--name-only', '-z', baseSha))
    .split('\0')
    .filter(Boolean);
  const read = ruleReader(git, baseSha);

  const prReview = await read(
    'pr-review',
    paths.filter((p) => /^\.pr-review\/rules\/[^/]+\/.+\.md$/.test(p)),
  );
  const { scoped, skipped } = withinBudget(
    await read('agents', scopedAgentFiles(paths, changedPaths)),
  );
  const rootAgentFiles = AGENT_FILES.filter((p) => paths.includes(p));
  const agents = [...scoped, ...(await read('agents', rootAgentFiles))];
  const adrPaths = paths.filter((p) => p.startsWith('docs/adr/'));
  const isChanged = (p: string) => changedPaths.includes(p);
  const changedAdrs = await read('adr', adrPaths.filter(isChanged));
  const adrsToLookUp = await Promise.all(
    adrPaths
      .filter((p) => !isChanged(p))
      .map(async (p) =>
        adrToLookUp(p, await git('show', `${baseSha}:${p}`), baseSha, changedPaths),
      ),
  );
  const adrs = [...changedAdrs, ...adrsToLookUp];
  const adrsForStandards = changedAdrs.length > 0 ? await read('adr', adrPaths) : adrs;
  const toolConfigs = await read(
    'tool-config',
    paths.filter((p) => TOOL_CONFIG.some((re) => re.test(basename(p)))),
  );
  return {
    forReviewer(key) {
      const { own, defaults } = ownRules(key, prReview);
      if (key === 'cartographer') return { rules: own, missing: null, skipped: [] };
      return {
        rules: [
          ...own,
          ...agents,
          ...(key === 'standards' ? adrsForStandards : adrs),
          ...(key === 'standards' ? toolConfigs : []),
          ...defaults,
        ],
        // Domain rules: `.pr-review/rules/domain/*.md`, or nested AGENTS.md/CLAUDE.md scoped to the change.
        missing:
          key === 'domain' && own.length === 0 && scoped.length === 0 ? NO_DOMAIN_RULES : null,
        skipped,
      };
    },
  };
}
