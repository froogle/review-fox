// The session's draft queue (spec §9): the drafts loaded from the server and kept in sync, and
// the order the queue shows them in. The components that render it are in drafts/DraftQueue.tsx.
import { useCallback, useEffect, useMemo, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { SEVERITIES } from '../../shared/nodeFindings';
import { del, type Draft, getJson, type LineRange, patchJson, postJson } from '../api';
import { useSessionEvents } from './sessionEvents';

export const where = (file: string, { line, endLine }: LineRange): string =>
  endLine === line ? `${file}:${line}` : `${file}:${line}–${endLine}`;

export interface DraftTextEdit {
  body: string;
  suggestedFix?: string;
}

export interface DraftsApi {
  drafts: Draft[]; // every draft but the suppressed ones and the follow-ups, which are kept apart
  suppressed: Draft[]; // findings the matching agent judged repeats of a prior issue (#22)
  // Replies to pushback on the user's GitHub threads (#23): not on a diff line; posted as replies (#24).
  followUps: Draft[];
  restore: (id: number) => Promise<void>; // a suppressed draft becomes a suggestion
  loadError: string | null;
  loaded: boolean;
  reload: () => void;
  add: (file: string, range: LineRange, body: string) => Promise<Draft>;
  acceptEdit: (id: number, change: DraftTextEdit) => Promise<void>;
  setState: (id: number, state: Draft['state']) => Promise<void>; // `suggested` undoes a decision (#41)
  remove: (id: number) => Promise<void>;
}

export type DraftDecisionApi = Pick<DraftsApi, 'setState' | 'acceptEdit'>;

export function useDrafts(sessionId: number): DraftsApi {
  const [all, setDrafts] = useState<Draft[]>([]);
  const drafts = useMemo(
    () => all.filter((d) => d.state !== 'suppressed' && d.followUp === null),
    [all],
  );
  const suppressed = useMemo(() => all.filter((d) => d.state === 'suppressed'), [all]);
  const followUps = useMemo(() => all.filter((d) => d.followUp !== null), [all]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const base = `/api/sessions/${sessionId}/drafts`;

  const reload = useCallback(() => {
    getJson<Draft[]>(base).then(
      (ds) => {
        setDrafts(ds);
        setLoadError(null);
        setLoaded(true);
      },
      (e: unknown) => setLoadError(errorMessage(e)),
    );
  }, [base]);
  useEffect(reload, [reload]);
  const { onRun } = useSessionEvents();
  useEffect(() => onRun((run) => run.status === 'done' && reload()), [onRun, reload]);

  const patch = useCallback(
    async (id: number, change: Partial<DraftTextEdit> & { state: Draft['state'] }) => {
      const d = await patchJson<Draft>(`${base}/${id}`, change);
      setDrafts((ds) => ds.map((x) => (x.id === id ? d : x)));
    },
    [base],
  );
  // Stable, so the review focus (reviewFocus.tsx) built on it is too.
  const setState = useCallback(
    (id: number, state: Draft['state']) => patch(id, { state }),
    [patch],
  );

  const acceptEdit = useCallback(
    (id: number, change: DraftTextEdit) => patch(id, { ...change, state: 'accepted' }),
    [patch],
  );

  return {
    drafts,
    suppressed,
    followUps,
    restore: (id: number) => setState(id, 'suggested'),
    loadError,
    loaded,
    reload,
    async add(file: string, range: LineRange, body: string) {
      const d = await postJson<Draft>(base, { file, ...range, body });
      setDrafts((ds) => [...ds, d]);
      return d;
    },
    acceptEdit,
    // `suggested` undoes a decision (#41).
    setState,
    async remove(id: number) {
      await del(`${base}/${id}`);
      setDrafts((ds) => ds.filter((x) => x.id !== id));
    },
  };
}

// Which draft a jump is about (directly, or through the finding it came from): it becomes the
// current draft.
export type DraftRef = { draftId: number } | { findingId: number };

const rank = (d: Draft) => (d.severity ? SEVERITIES.indexOf(d.severity) : SEVERITIES.length);

// An agent's suggestion you have accepted or discarded (#41): it rolls up out of the way.
export const isDecided = (d: Draft): boolean => d.origin === 'agent' && d.state !== 'suggested';

function byRank(a: Draft, b: Draft): number {
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  const byFile = a.file.localeCompare(b.file);
  if (byFile !== 0) return byFile;
  return a.line === b.line ? a.id - b.id : a.line - b.line;
}

// The queue's order (#41): suggestions still to decide (blockers first), then your own drafts,
// then decided suggestions; drafts already posted are apart from all of them (#20).
export function queueOrder(
  drafts: Draft[],
): Record<'undecided' | 'yours' | 'decided' | 'posted', Draft[]> {
  const sorted = drafts.toSorted(byRank);
  const unposted = sorted.filter((d) => d.state !== 'posted');
  return {
    undecided: unposted.filter((d) => d.origin === 'agent' && d.state === 'suggested'),
    yours: unposted.filter((d) => d.origin === 'user'),
    decided: unposted.filter(isDecided),
    posted: sorted.filter((d) => d.state === 'posted'),
  };
}

// How many drafts will be posted: accepted, and not flagged stale by a rebase (spec §9, §11).
export const postableCount = (drafts: Draft[]): number =>
  drafts.filter((d) => d.state === 'accepted' && !d.stale).length;
