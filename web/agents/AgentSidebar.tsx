import { type JSX, type ReactNode, useEffect, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { FOX_BLINKER, FOX_FACE, FOX_HAPPY, FOX_SORRY } from '../../shared/foxSprites';
import {
  type AgentRun,
  getJson,
  postJson,
  type RunnerInfo,
  type Session,
  type SessionConfig,
} from '../api';
import type { DraftsApi } from '../sessionState/draftQueue';
import type { Rebase } from '../sessionState/rebase';
import { useSessionEvents } from '../sessionState/sessionEvents';
import { baseName } from '../ui/baseName';
import { Fox } from '../ui/Fox';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Spinner';
import { AgentDetail } from './AgentDetail';
import { formatTokens, statusClass, statusLabel, tokenBreakdown } from './agentStatus';
import { OpenInTerminal } from './OpenInTerminal';
import { PromptDialog } from './PromptDialog';
import { RerunAll } from './RerunAll';

export function AgentSidebar({
  session,
  drafts,
  rebase,
}: {
  session: Session;
  drafts: DraftsApi;
  rebase: Rebase;
}): JSX.Element {
  const sessionId = session.id;
  const { runs, live, reopened } = useSessionEvents();
  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [reviewerErrors, setReviewerErrors] = useState<string[]>([]);
  const [runner, setRunner] = useState<RunnerInfo | null>(null);

  const [openKey, setOpenKey] = useState<string | null>(null);
  const [promptOf, setPromptOf] = useState<AgentRun | null>(null);
  const [rerunConfirmOpen, setRerunConfirmOpen] = useState(false);
  // The agents the session's repo has a prompt override for (#45).
  const [customised, setCustomised] = useState<ReadonlySet<string>>(new Set());

  // The repo's .pr-review/config.json (base commit) and its customised agents. A failed check
  // stays quiet: runs report it too.
  useEffect(() => {
    getJson<SessionConfig>(`/api/sessions/${sessionId}/config`)
      .then((c) => {
        setConfigError(c.error);
        setReviewerErrors(c.reviewerErrors);
        setCustomised(new Set(c.customised));
      })
      .catch(() => {
        // stays quiet (see above)
      });
  }, [sessionId]);

  // Agents normally run in hc terminals, which the cards can open; say so quietly when the server
  // fell back to claude -p.
  useEffect(() => {
    getJson<RunnerInfo>('/api/runner')
      .then(setRunner)
      .catch(() => {
        // without the runner's answer there is nothing to say and no terminal to open
      });
  }, []);

  async function post(url: string) {
    setError(null);
    try {
      await postJson(url);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function showOnlyRerunConfirm(open: boolean) {
    setRerunConfirmOpen(open);
    if (!open) return;
    setOpenKey(null);
    setPromptOf(null);
  }

  const open = runs?.find((r) => r.agentKey === openKey);
  const tileInitials = distinctInitials((runs ?? []).map((r) => [r.agentKey, r.name]));

  return (
    <aside aria-label="Agents" className="stack">
      <div className="row agents-head">
        <h2>Agents</h2>
        {runs !== null && (
          <RerunAll
            session={session}
            rebase={rebase}
            runs={runs}
            asking={rerunConfirmOpen}
            onAsk={showOnlyRerunConfirm}
          />
        )}
      </div>
      {typeof runner?.fallback === 'string' && (
        <p className="card-sub muted" title={`Running agents with claude -p: ${runner.fallback}`}>
          Headless agents · hc unavailable
        </p>
      )}
      {configError !== null && <p role="alert">{configError}</p>}
      {reviewerErrors.map((e) => (
        <p key={e} role="alert">
          {e}
        </p>
      ))}
      {runs?.map((run) => (
        <AgentCard
          key={run.agentKey}
          run={run}
          initial={tileInitials.get(run.agentKey) ?? ''}
          customised={customised.has(run.agentKey)}
          terminals={runner?.terminals === true}
          open={openKey === run.agentKey}
          onToggle={() => {
            setRerunConfirmOpen(false);
            setPromptOf(null);
            setOpenKey((k) => (k === run.agentKey ? null : run.agentKey));
          }}
          onRetry={() => void post(`/api/sessions/${sessionId}/agents/${run.agentKey}/run`)}
          onPrompt={() => {
            setRerunConfirmOpen(false);
            setOpenKey(null);
            setPromptOf(run);
          }}
        />
      ))}
      {error !== null && <p role="alert">{error}</p>}
      {promptOf && (
        <PromptDialog
          key={promptOf.agentKey}
          sessionId={sessionId}
          agentKey={promptOf.agentKey}
          name={promptOf.name}
          repoName={baseName(session.repo)}
          onClose={() => setPromptOf(null)}
          onChange={(view) => {
            const key = promptOf.agentKey;
            setCustomised((s) => {
              const next = new Set(s);
              if (view.overridden) next.add(key);
              else next.delete(key);
              return next;
            });
            setPromptOf(null);
          }}
        />
      )}
      {open && (
        // A drawer over the main area (agents.css .agent-drawer), not stacked under the cards.
        <div className="drawer agent-drawer">
          <button
            className="btn-subtle agent-drawer-close"
            aria-label={`Close ${open.name} details`}
            onClick={() => setOpenKey(null)}
          >
            ✕
          </button>
          <AgentDetail
            key={open.agentKey}
            sessionId={sessionId}
            run={open}
            live={live[open.id] ?? []}
            reopened={reopened}
            drafts={drafts}
          />
        </div>
      )}
    </aside>
  );
}

function AgentCard({
  run,
  initial,
  customised,
  terminals,
  open,
  onToggle,
  onRetry,
  onPrompt,
}: {
  run: AgentRun;
  initial: string;
  customised: boolean; // the repo has a prompt override for the agent
  terminals: boolean; // agents run in hc terminals that can be opened
  open: boolean;
  onToggle: () => void;
  onRetry: () => void;
  onPrompt: () => void;
}) {
  const map = run.agentKey === 'cartographer'; // draws the diagram; has no findings
  const followUp = run.agentKey === 'follow-up'; // writes follow-ups (#23), not findings
  const status = map && run.status === 'done' ? 'Map ready' : statusLabel(run);
  return (
    <article
      aria-label={run.name}
      aria-expanded={open}
      aria-current={open || undefined}
      tabIndex={0}
      className={`card agent-card ${statusClass(run)}`}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      <AgentTile run={run} initial={initial} />
      <span className="card-body">
        <span className="card-label">
          {run.name}
          {customised && <span className="badge"> customised</span>}
        </span>
        <span className="card-sub">
          {status}
          {run.status === 'done' &&
            run.verdict !== 'no-rules' &&
            !map &&
            !followUp &&
            ` · ${run.findings.length} finding${run.findings.length === 1 ? '' : 's'}`}
        </span>
        <span className="card-sub" title={tokenBreakdown(run)}>
          {formatTokens(run.inputTokens + run.outputTokens)} tokens
        </span>
        {run.status === 'error' && (
          <span className="card-sub" title={run.error ?? undefined}>
            {run.error}
          </span>
        )}
        {/* A run that finished with a note, e.g. its duplicate check failed (#22). */}
        {run.status === 'done' && run.error !== null && run.error !== '' && (
          <span className="card-sub card-warning" title={run.error}>
            {run.error}
          </span>
        )}
        {run.status === 'working' && terminals && (
          <OpenInTerminal sessionId={run.sessionId} agentKey={run.agentKey} />
        )}
      </span>
      <span className="agent-card-actions">
        {run.status === 'error' && (
          <CardAction label="Retry" title={`Run ${run.name} again`} onClick={onRetry}>
            <path d="M13 8a5 5 0 1 1-1.5-3.5" />
            <path d="M13 2.5V5h-2.5" />
          </CardAction>
        )}
        <CardAction
          label="Instructions"
          title={`Edit ${run.name}'s instructions for this repo`}
          onClick={onPrompt}
        >
          <path d="M4 2.5h5.5L12 5v8.5H4z" />
          <path d="M6 7.5h4M6 10h4" />
        </CardAction>
      </span>
    </article>
  );
}

function CardAction({
  label,
  title,
  onClick,
  children,
}: {
  label: string;
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      className="btn-subtle icon-button"
      aria-label={label}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <Icon size={16} strokeWidth={1.5}>
        {children}
      </Icon>
    </button>
  );
}

const TILE_FOX = {
  working: FOX_BLINKER,
  error: FOX_SORRY,
  'no-rules': FOX_FACE,
  clean: FOX_HAPPY,
} as const;

function tileState(run: AgentRun): keyof typeof TILE_FOX | 'queued' | 'blocker' {
  if (run.status === 'queued' || run.status === 'working' || run.status === 'error')
    return run.status;
  if (run.verdict === 'blocker' || run.verdict === 'no-rules') return run.verdict;
  return 'clean';
}

const initials = (name: string): string =>
  name
    .match(/\b[A-Z]/g)
    ?.slice(0, 2)
    .join('') ?? name.slice(0, 1);

const letters = (name: string): string => name.replaceAll(/[^\p{L}]/gu, '');

function clashing(shown: Map<string, string>): string[] {
  const counts = new Map<string, number>();
  for (const initial of shown.values()) counts.set(initial, (counts.get(initial) ?? 0) + 1);
  return [...shown].filter(([, initial]) => (counts.get(initial) ?? 0) > 1).map(([key]) => key);
}

function distinctInitials(agents: [key: string, name: string][]): Map<string, string> {
  const names = new Map(agents);
  const nameOf = (key: string): string => names.get(key) ?? '';
  const shown = new Map(agents.map(([key, name]) => [key, initials(name)]));
  for (const key of clashing(shown)) shown.set(key, letters(nameOf(key)).slice(0, 2));
  const still = clashing(shown);
  const taken = new Set([...shown].filter(([key]) => !still.includes(key)).map(([, s]) => s));
  for (const key of still) {
    const [first = '', second = '', ...rest] = letters(nameOf(key));
    const pick = rest.map((c) => first + second + c).find((s) => !taken.has(s)) ?? first + second;
    taken.add(pick);
    shown.set(key, pick);
  }
  return shown;
}

function AgentTile({ run, initial }: { run: AgentRun; initial: string }): JSX.Element {
  const state = tileState(run);
  if (state === 'blocker') return <span className="card-icon">{initial}</span>;
  return (
    <span className="card-icon agent-tile" data-state={state}>
      {state === 'queued' ? <Spinner /> : <Fox sprite={TILE_FOX[state]} />}
      <span className="agent-initial" aria-hidden>
        {initial}
      </span>
    </span>
  );
}
