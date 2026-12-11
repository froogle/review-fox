import { errorMessage } from '../../shared/errors';
import type { AgentSpec, PromptDiff } from '../agents/runner';
import type { Db } from '../db';
import type { Draft } from '../drafts';
import type { Exec } from '../exec';
import type { GitHub } from '../github';
import type { ReviewThread } from '../reviewThreads';
import { reviewSubject, type Session } from '../session';
import {
  CARTOGRAPHER,
  type Cartographer,
  cartographerSpec,
  cartographerTask,
} from './cartographer';
import { CONFIDENTIAL_SYSTEM_NOTICE } from './confidentiality';
import {
  applyAgentConfig,
  ConfigError,
  type ParsedConfig,
  parseRepoConfig,
  readRepoConfig,
  type ReviewerConfig,
} from './config';
import {
  buildPrompt,
  gatherContext,
  promptDiff,
  type PushbackCheck,
  type ReviewContext,
} from './context';
import type { DiagramOutput } from './diagram';
import { discoverExtraReviewers, extraReviewerFile } from './extraReviewers';
import {
  FOLLOW_UP,
  type FollowUpAgent,
  type FollowUpOutput,
  followUpPrompt,
  followUpSpec,
  isFollowUpAgent,
} from './followUp';
import {
  ConfidentialPromptError,
  deleteOverride,
  OverrideError,
  readOverride,
  saveOverride,
} from './promptOverrides';
import type { Pushback } from './pushback';
import { type Reviewer, REVIEWERS, reviewerSpec, type ReviewResult } from './reviewers';
import {
  collectExternalReviewers,
  type ExternalRulePack,
  resolveRulePacks,
  RulePackError,
  type RulePackProvider,
} from './rulePacks';
import type { ReviewerRules } from './rules';

export type Agent = Reviewer | Cartographer | FollowUpAgent;

// The agents every repo has; an extra reviewer may not take their keys.
export const BUILT_IN_AGENTS: Agent[] = [...REVIEWERS, CARTOGRAPHER, FOLLOW_UP];

// Whether `agent` is built in, so can have a prompt override. By key: extra reviewers can't take
// a built-in key.
const isBuiltIn = (agent: Agent): boolean => BUILT_IN_AGENTS.some((a) => a.key === agent.key);

// Whether `agent` is a confidential external reviewer whose prompt must never be disclosed.
const isConfidentialAgent = (agent: Agent): boolean =>
  'confidential' in agent && agent.confidential;

const CONFIDENTIAL_PROMPT_MESSAGE = 'Confidential reviewer prompts cannot be viewed or edited';

const isConfidentialBrief = (agent: Agent, rules: ReviewerRules): boolean =>
  isConfidentialAgent(agent) || rules.rules.some((r) => r.confidential === true);

const confidentialTextsOf = (agent: Agent, rules: ReviewerRules): string[] => [
  ...(isConfidentialAgent(agent) && 'focus' in agent ? [agent.focus] : []),
  ...rules.rules.filter((r) => r.confidential === true).map((r) => r.content),
];

const withConfidentialNotice = <T>(spec: AgentSpec<T>, confidential: boolean): AgentSpec<T> =>
  confidential
    ? { ...spec, systemPrompt: `${spec.systemPrompt}\n\n${CONFIDENTIAL_SYSTEM_NOTICE}` }
    : spec;

// What one agent is started with; T is its spec's output type.
export interface Brief<T> {
  rules: ReviewerRules; // the rules sent; `missing` = nothing to review against
  confidential: boolean; // true when the agent or any of its rules is marked confidential
  // Confidential rule contents and reviewer focus for output leak scanning (empty when non-confidential).
  confidentialTexts: readonly string[];
  config: ReviewerConfig | undefined; // the agent's entry in the repo config
  spec: AgentSpec<T>; // with that entry applied
  prompt: string;
  diff: PromptDiff; // the diff in `prompt`, for a backend that sends it as files (#90)
  // The PR history as it stood before the run (#22): what the matching agent checks findings against.
  prior: PriorIssues;
}

// What a follow-up run is started with (#23): its brief and the threads it answers.
export type FollowUpBrief = Brief<FollowUpOutput> & { pushback: Pushback[] };

// Prior issues (#21) and the drafts the user restored from suppressed (#22).
export interface PriorIssues {
  drafts: Draft[];
  threads: ReviewThread[];
  restored: Draft[];
}

// A review of a session at its base..head: the agents that apply, the repo config, and the
// review context, gathered once on the first brief and shared by every agent briefed after it.
export interface ReviewPlan {
  session: Session;
  agents: Agent[]; // started by every Run review: built-in reviewers, extra reviewers, Cartographer
  // Any of those, or the follow-up agent (#23), which a Run review starts only on pushback.
  agent(key: string): Agent | undefined;
  // Whether `agent` is confidential itself or receives rules from a confidential external pack.
  isConfidential(agent: Agent): boolean;
  config: ParsedConfig; // `error` is shown in the UI, and every brief fails with it
  rulePackError: string | null; // set when the external rule pack provider failed; fails briefs closed
  reviewerErrors: string[]; // .pr-review/reviewers/ or external pack reviewers that could not load
  // Throws ConfigError for an invalid config.
  brief(agent: Reviewer): Promise<Brief<ReviewResult>>;
  brief(agent: Cartographer): Promise<Brief<DiagramOutput>>;
  brief(agent: FollowUpAgent): Promise<FollowUpBrief>;
  brief(agent: Agent): Promise<Brief<ReviewResult> | Brief<DiagramOutput> | FollowUpBrief>;
  // The threads with pushback (#23), from the context every brief shares. Rejects as the context
  // does (an invalid config, a failure to gather it).
  pushback(): Promise<PushbackCheck>;
  // The agent's system prompt as its brief would have it; undefined for an unknown agent. Throws
  // ConfigError for an invalid config.
  promptView(key: string): PromptView | undefined;
  // Save or reset (back to the default) the session's repo's prompt override for a built-in
  // agent, then its prompt view; undefined for an unknown agent. Throw OverrideError for an extra
  // reviewer (edited in its file in the repo) or invalid text, ConfigError for an invalid config.
  savePrompt(key: string, text: string, now: Date): PromptView | undefined;
  resetPrompt(key: string): PromptView | undefined;
}

// An agent's system prompt, split around the part a prompt override replaces.
interface PromptParts {
  before: string; // read-only text before the editable part
  text: string; // the editable part: a reviewer's focus, the Cartographer's guidance
  after: string; // read-only text after it
}

export type PromptView =
  // A built-in agent's: `overridden` = the repo has a prompt override for it.
  | (PromptParts & { editable: true; overridden: boolean })
  // An extra reviewer's, edited in `file`, the repo file that defines it, instead.
  | (PromptParts & { editable: false; overridden: false; file: string });

// Stands in for the editable part, to find where the spec builders put it.
const EDITABLE = '\0editable\0';

export async function reviewPlan(
  deps: { db: Db; exec: Exec; github: GitHub; rulePacks?: RulePackProvider | undefined },
  session: Session,
): Promise<ReviewPlan> {
  let packs: readonly ExternalRulePack[] = [];
  let rulePackError: string | null = null;
  try {
    packs = await resolveRulePacks(deps.rulePacks, {
      repo: session.repo,
      baseSha: session.baseSha,
    });
  } catch (e) {
    if (e instanceof RulePackError) {
      rulePackError = e.message;
    } else {
      console.error(`Could not load external rule packs: ${errorMessage(e)}`);
      rulePackError = 'Could not load external rule packs';
    }
  }
  const builtInKeys = BUILT_IN_AGENTS.map((a) => a.key);
  const external = collectExternalReviewers(packs, builtInKeys);
  const externalReviewers = external.reviewers;
  const mandatoryExternalKeys = externalReviewers
    .filter((r) => r.mandatory === true)
    .map((r) => r.key);
  // Read from the main repo, which holds the fetched commits and outlives the worktree.
  const extras = await discoverExtraReviewers(
    deps.exec,
    session.repo,
    session.baseSha,
    builtInKeys,
    mandatoryExternalKeys,
  );
  const repoExtraKeys = new Set(extras.reviewers.map((r) => r.key));
  const activeExternalReviewers = externalReviewers.filter(
    (r) => r.mandatory === true || !repoExtraKeys.has(r.key),
  );
  const agents: Agent[] = [
    ...REVIEWERS,
    ...activeExternalReviewers,
    ...extras.reviewers,
    CARTOGRAPHER,
  ];
  const config = parseRepoConfig(
    await readRepoConfig(deps.exec, session.repo, session.baseSha),
    agents.map((a) => a.key),
  );
  const agentOf = (key: string) => [...agents, FOLLOW_UP].find((a) => a.key === key);
  const isConfidential = (agent: Agent): boolean =>
    isConfidentialAgent(agent) ||
    packs.some((p) => p.confidential && (p.rules[agent.key]?.length ?? 0) > 0);
  // An agent's spec with its repo config entry applied: what its runs are started with.
  const specOf = (agent: Agent): AgentSpec<ReviewResult | DiagramOutput | FollowUpOutput> => {
    if (rulePackError !== null) throw new RulePackError(rulePackError);
    if (!config.ok) throw new ConfigError(config.error);
    if (isFollowUpAgent(agent)) return followUpSpec(agent); // not in the repo config
    const spec = 'focus' in agent ? reviewerSpec(agent) : cartographerSpec(agent);
    return applyAgentConfig<ReviewResult | DiagramOutput>(spec, config.config.reviewers[agent.key]);
  };
  // The agent as its runs are started: a built-in agent with the repo's prompt override (if any)
  // as its editable part. Read when a brief or view is built, so a save applies to runs started
  // afterwards and never to one in progress. An extra reviewer is edited in its file instead.
  const started = (agent: Agent): { agent: Agent; overridden: boolean } => {
    const override = isBuiltIn(agent) ? readOverride(deps.db, session.repo, agent.key) : undefined;
    return override === undefined
      ? { agent, overridden: false }
      : { agent: editablePart(agent).replaced(override), overridden: true };
  };
  let context: Promise<ReviewContext> | undefined;
  const gathered = () => {
    if (rulePackError !== null) throw new RulePackError(rulePackError);
    if (!config.ok) throw new ConfigError(config.error);
    context ??= gatherContext(deps, session, config.config, packs);
    return context;
  };
  // A head file's contents, or null when it isn't there (read in the main repo, as diffs are).
  const readHead = (path: string) =>
    deps.exec('git', ['show', `${session.headSha}:${path}`], { cwd: session.repo }).then(
      (r) => r.stdout,
      () => null,
    );
  function brief(agent: Reviewer): Promise<Brief<ReviewResult>>;
  function brief(agent: Cartographer): Promise<Brief<DiagramOutput>>;
  function brief(agent: FollowUpAgent): Promise<FollowUpBrief>;
  function brief(agent: Agent): Promise<Brief<ReviewResult> | Brief<DiagramOutput> | FollowUpBrief>;
  async function brief(
    agent: Agent,
  ): Promise<Brief<ReviewResult | DiagramOutput | FollowUpOutput> | FollowUpBrief> {
    const ctx = await gathered();
    if (!config.ok) throw new ConfigError(config.error); // (gathered() has checked it)
    const rules = ctx.rules.forReviewer(agent.key);
    const confidential = isConfidentialBrief(agent, rules);
    const confidentialTexts = confidential ? confidentialTextsOf(agent, rules) : [];
    if (isFollowUpAgent(agent)) {
      if ('error' in ctx.pushback)
        throw new Error(`Could not check review threads for pushback: ${ctx.pushback.error}`);
      const pushback = ctx.pushback.threads;
      const spec = followUpSpec({ ...agent, guidance: editablePart(started(agent).agent).text });
      return {
        rules,
        confidential,
        confidentialTexts,
        config: undefined,
        spec: withConfidentialNotice(spec, confidential),
        prompt: await followUpPrompt(ctx, session, pushback, readHead),
        diff: promptDiff(ctx.diff, session),
        prior: { drafts: [], threads: [], restored: [] },
        pushback,
      };
    }
    // The Cartographer's prompt starts with its own task; a reviewer's with the default one.
    const task =
      agent.key === CARTOGRAPHER.key ? cartographerTask(reviewSubject(session)) : undefined;
    return {
      rules,
      confidential,
      confidentialTexts,
      config: config.config.reviewers[agent.key],
      spec: withConfidentialNotice(specOf(started(agent).agent), confidential),
      prompt: buildPrompt(ctx, session, agent.key, task),
      diff: promptDiff(ctx.diff, session),
      prior: { drafts: ctx.priorDrafts, threads: ctx.threads, restored: ctx.restoredDrafts },
    };
  }
  function promptView(key: string): PromptView | undefined {
    if (rulePackError !== null) throw new RulePackError(rulePackError);
    const agent = agentOf(key);
    if (!agent) return undefined;
    if (isConfidentialAgent(agent)) throw new ConfidentialPromptError(CONFIDENTIAL_PROMPT_MESSAGE);
    const shown = started(agent);
    const { text, replaced } = editablePart(shown.agent);
    const [before = '', after = ''] = specOf(replaced(EDITABLE)).systemPrompt.split(EDITABLE);
    return isBuiltIn(agent)
      ? { before, text, after, editable: true, overridden: shown.overridden }
      : { before, text, after, editable: false, overridden: false, file: extraReviewerFile(key) };
  }
  // Applies `change` to a built-in agent's prompt override, then views its prompt.
  function changePrompt(key: string, change: () => void): PromptView | undefined {
    if (rulePackError !== null) throw new RulePackError(rulePackError);
    const agent = agentOf(key);
    if (!agent) return undefined;
    if (isConfidentialAgent(agent)) throw new ConfidentialPromptError(CONFIDENTIAL_PROMPT_MESSAGE);
    if (!isBuiltIn(agent)) throw new OverrideError(`${agent.name}'s prompt can't be edited here`);
    change();
    return promptView(key);
  }
  return {
    session,
    agents,
    agent: agentOf,
    isConfidential,
    config,
    rulePackError,
    reviewerErrors: [...external.errors, ...extras.errors],
    brief,
    pushback: async () => (await gathered()).pushback,
    promptView,
    savePrompt: (key, text, now) =>
      changePrompt(key, () => saveOverride(deps.db, session.repo, key, text, now)),
    resetPrompt: (key) => changePrompt(key, () => deleteOverride(deps.db, session.repo, key)),
  };
}

// The part of an agent's prompt a prompt override replaces (a reviewer's focus, the
// Cartographer's guidance): its text, and the agent with `text` in its place.
function editablePart(agent: Agent): { text: string; replaced: (text: string) => Agent } {
  return 'focus' in agent
    ? { text: agent.focus, replaced: (focus) => ({ ...agent, focus }) }
    : { text: agent.guidance, replaced: (guidance) => ({ ...agent, guidance }) };
}
