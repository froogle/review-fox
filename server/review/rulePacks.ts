import type { Reviewer } from './reviewers';

// Generic external rule packs supplied to buildApp() by host callers.
// Packs may contribute rules for built-in or custom reviewers and optional custom reviewers.

const DEFAULT_EXTERNAL_MODEL = 'sonnet';
const MAX_MEMOIZED_PACKS = 256;
export const REVIEWER_KEY = /^[a-z0-9][a-z0-9_-]*$/;

// Expected failure from an invalid external rule pack or a failing RulePackProvider.
export class RulePackError extends Error {}

export interface ExternalRule {
  /** Opaque public rule identifier (cited in findings and rulesUsed). */
  id: string;
  /** Rule instructions injected into the reviewer prompt. */
  content: string;
}

export interface ExternalReviewer {
  /** Unique lowercase key (letters, digits, "-" or "_"). */
  key: string;
  /** Display name shown on runs and findings. */
  name: string;
  /** Model alias or identifier; defaults to 'sonnet'. */
  model?: string;
  /** Reviewer-specific focus prompt. */
  focus: string;
}

export interface ExternalRulePack {
  /** Unique pack identifier. */
  id: string;
  /** When true, rules and custom reviewers cannot be shadowed or overridden by local repo files. */
  mandatory: boolean;
  // When true, rule prose and custom reviewer prompts are withheld from review-fox storage,
  // transcripts, prompt inspection APIs, and terminal attach. Requires the CLI backend; the hc
  // backend refuses confidential runs.
  confidential: boolean;
  /** Rules keyed by reviewer key (built-in or custom). */
  rules: Record<string, ExternalRule[]>;
  /** Optional custom reviewers contributed by this pack. */
  reviewers?: ExternalReviewer[];
}

export interface RulePackContext {
  repo: string;
  baseSha: string;
}

// Static pack array or function invoked per `{ repo, baseSha }`. `buildApp()` memoizes function
// providers per `(repo, baseSha)` (dropping rejected calls so transient errors can recover), so
// callers should still keep providers fast and bounded.
export type RulePackProvider =
  | readonly ExternalRulePack[]
  | ((
      context: RulePackContext,
    ) => readonly ExternalRulePack[] | Promise<readonly ExternalRulePack[]>);

// Wraps a function RulePackProvider so repeated reviewPlan() calls for the same (repo, baseSha)
// share one in-flight/resolved lookup. Rejections are evicted so transient failures can recover.
export function memoizeRulePackProvider(
  provider: RulePackProvider | undefined,
): RulePackProvider | undefined {
  if (typeof provider !== 'function') return provider;
  const cache = new Map<string, Promise<readonly ExternalRulePack[]>>();
  return (context: RulePackContext) => {
    const key = `${context.repo}\0${context.baseSha}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    if (cache.size >= MAX_MEMOIZED_PACKS) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const pending = (async () => provider(context))().catch((err: unknown) => {
      cache.delete(key);
      throw err;
    });
    cache.set(key, pending);
    return pending;
  };
}

export async function resolveRulePacks(
  provider: RulePackProvider | undefined,
  context: RulePackContext,
): Promise<readonly ExternalRulePack[]> {
  if (provider === undefined) return [];
  return typeof provider === 'function' ? provider(context) : provider;
}

export function sortPacksMandatoryFirst(packs: readonly ExternalRulePack[]): ExternalRulePack[] {
  return [...packs.filter((p) => p.mandatory), ...packs.filter((p) => !p.mandatory)];
}

function validateExternalReviewer(
  pack: ExternalRulePack,
  r: ExternalReviewer,
  reserved: ReadonlySet<string>,
): string | null {
  if (!REVIEWER_KEY.test(r.key))
    return `External rule pack "${pack.id}" has invalid reviewer key "${r.key}" (must be lowercase letters, digits, "-" or "_")`;
  if (reserved.has(r.key))
    return `External rule pack "${pack.id}" cannot define built-in agent key "${r.key}"`;
  if (r.focus.trim() === '')
    return `External rule pack "${pack.id}" reviewer "${r.key}" has an empty focus`;
  return null;
}

// Collects validated custom reviewers from external packs, skipping malformed entries and reporting
// each reason in `errors` so plan-dependent routes stay available. Mandatory packs take precedence
// over non-mandatory packs on duplicate keys.
export function collectExternalReviewers(
  packs: readonly ExternalRulePack[],
  builtInKeys: readonly string[],
): { reviewers: Reviewer[]; errors: string[] } {
  const reserved = new Set(builtInKeys);
  const byKey = new Map<string, Reviewer>();
  const errors: string[] = [];
  for (const pack of sortPacksMandatoryFirst(packs)) {
    const reviewers = pack.reviewers ?? [];
    for (const r of reviewers) {
      const problem = validateExternalReviewer(pack, r, reserved);
      if (problem !== null) {
        errors.push(problem);
        continue;
      }
      if (byKey.has(r.key)) continue;
      byKey.set(r.key, {
        key: r.key,
        name: r.name,
        model: r.model ?? DEFAULT_EXTERNAL_MODEL,
        focus: r.focus,
        packId: pack.id,
        mandatory: pack.mandatory,
        confidential: pack.confidential,
      });
    }
  }
  return { reviewers: [...byKey.values()], errors };
}

// Strict variant of collectExternalReviewers: throws RulePackError on the first invalid reviewer.
export function extractExternalReviewers(
  packs: readonly ExternalRulePack[],
  builtInKeys: readonly string[],
): Reviewer[] {
  const { reviewers, errors } = collectExternalReviewers(packs, builtInKeys);
  if (errors[0] !== undefined) throw new RulePackError(errors[0]);
  return reviewers;
}
