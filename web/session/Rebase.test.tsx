import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { Draft, RebaseState, Session, SessionStep } from '../api';
import { aDraft, aSession } from '../testing/builders';
import { SessionView } from './SessionView';

vi.mock('../code/DiffEditor', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }));

const OLD = 'a'.repeat(40);
const NEW = 'c'.repeat(40);

const session = aSession({ headSha: OLD });
const renderSession = (onSession: (s: Session) => void = () => {}) =>
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={onSession}
    />,
  );

const LABELS = [
  'Resolving PR',
  'Fetching PR head',
  'Fetching base branch',
  'Computing merge-base',
  'Re-anchoring drafts',
  'Moving worktree',
];
type Last = 'active' | 'failed' | 'done';
const stepStatus = (i: number, done: number, last: Last): SessionStep['status'] => {
  if (i < done) return 'done';
  return i === done ? last : 'pending';
};
const steps = (done: number, last: Last) =>
  LABELS.map((label, i) => ({
    label,
    status: stepStatus(i, done, last),
    startedAt: i <= done ? '2026-11-28T12:00:00.000Z' : null,
    finishedAt: null,
  }));

const running: RebaseState = {
  status: 'running',
  fromHead: OLD,
  steps: steps(1, 'active'),
  error: null,
  result: null,
};

// A comment the user wrote on the old head.
const draft = (over: Partial<Draft>): Draft =>
  aDraft({
    origin: 'user',
    agentRunId: null,
    severity: null,
    agentKey: null,
    agentName: null,
    state: 'accepted',
    file: 'feature.ts',
    line: 3,
    endLine: 3,
    body: 'note',
    anchoredSha: OLD,
    ...over,
  });

// `afterRebase` is what GET /api/sessions/1 answers once the rebase POST has been made.
function stubApi(afterRebase: Session, drafts: Draft[] = [], failedPolls = 0) {
  let rebased = false;
  let failsLeft = failedPolls;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/remote-head')
      return Response.json({ headSha: NEW, changed: !rebased });
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/rebase' && method === 'POST') {
      rebased = true;
      return Response.json({ ...session, rebase: running });
    }
    if (url === '/api/sessions/1/rebase' && method === 'DELETE')
      return new Response(null, { status: 204 });
    if (url === '/api/sessions/1' && rebased && failsLeft > 0) {
      failsLeft--;
      return Response.json({ error: 'database locked' }, { status: 500 });
    }
    if (url === '/api/sessions/1') return Response.json(rebased ? afterRebase : session);
    if (url === '/api/sessions/1/agents/security/run' && method === 'POST')
      return Response.json({ id: 9 });
    if (url === '/api/sessions/1/drafts') return Response.json(drafts);
    if (url === '/api/sessions/1/files') return Response.json([]);
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function clickRebase() {
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Rebase session' }));
}

describe('rebasing the session from the new-commits banner', () => {
  it('shows step progress, then the outcome, and offers re-runs for agents whose files changed', async () => {
    const done: Session = {
      ...session,
      headSha: NEW,
      rebase: {
        status: 'done',
        fromHead: OLD,
        steps: steps(6, 'done'),
        error: null,
        result: {
          toHead: NEW,
          reanchored: 2,
          flagged: 1,
          changedFiles: ['feature.ts'],
          rerun: [{ key: 'security', name: 'Security' }],
        },
      },
    };
    const fetchMock = stubApi(done);
    const onSession = vi.fn();
    renderSession(onSession);

    await clickRebase();

    const progress = await screen.findByRole('list', { name: 'Rebasing session' });
    expect(
      within(progress)
        .getAllByRole('listitem')
        .map((li) => li.className),
    ).toEqual([
      'step-done',
      'step-active',
      'step-pending',
      'step-pending',
      'step-pending',
      'step-pending',
    ]);
    const outcome = await screen.findByRole('region', { name: 'Rebase result' });
    expect(outcome.textContent).toContain('Rebased onto ccccccc');
    expect(outcome.textContent).toContain('2 drafts re-anchored');
    expect(outcome.textContent).toContain('1 flagged');
    expect(onSession).toHaveBeenLastCalledWith(done);
    expect(screen.queryByText(/PR has new commits/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/sessions/1/agents/security/run',
      expect.anything(),
    );

    await userEvent.click(within(outcome).getByRole('button', { name: 'Re-run Security' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/agents/security/run',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(await within(outcome).findByText(/Security started/)).toBeTruthy();
  });

  it('a failed progress check shows its error and keeps checking until the rebase finishes', async () => {
    const done: Session = {
      ...session,
      headSha: NEW,
      rebase: {
        status: 'done',
        fromHead: OLD,
        steps: steps(6, 'done'),
        error: null,
        result: { toHead: NEW, reanchored: 0, flagged: 0, changedFiles: [], rerun: [] },
      },
    };
    stubApi(done, [], 1);
    renderSession();

    await clickRebase();

    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert.textContent).toContain('Could not check the rebase, still trying');
    expect(alert.textContent).toContain('database locked');
    expect(screen.getByRole('list', { name: 'Rebasing session' })).toBeTruthy();

    expect(
      await screen.findByRole('region', { name: 'Rebase result' }, { timeout: 3000 }),
    ).toBeTruthy();
    expect(screen.queryByText('Could not check the rebase, still trying')).toBeNull();
  });

  it('says which step failed and that the session is still at its old head', async () => {
    const failed: Session = {
      ...session,
      rebase: {
        status: 'failed',
        fromHead: OLD,
        steps: steps(1, 'failed'),
        error: 'fatal: could not fetch',
        result: null,
      },
    };
    stubApi(failed);
    renderSession();

    await clickRebase();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Rebase failed at “Fetching PR head”');
    expect(alert.textContent).toContain('fatal: could not fetch');
    expect(alert.textContent).toContain('still at aaaaaaa');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('a failed Retry says why and keeps the failed rebase with Retry enabled', async () => {
    const failed: Session = {
      ...session,
      rebase: {
        status: 'failed',
        fromHead: OLD,
        steps: steps(1, 'failed'),
        error: 'fatal: could not fetch',
        result: null,
      },
    };
    const fetchMock = stubApi(failed);
    renderSession();
    await clickRebase();
    await screen.findByText(/Rebase failed at/);
    const answer = fetchMock.getMockImplementation();
    if (!answer) throw new Error('expected a stubbed fetch');
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === '/api/sessions/1/rebase' && init?.method === 'POST'
        ? Response.json({ error: 'disk full' }, { status: 500 })
        : answer(url, init),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    const startError = await screen.findByText(/Could not start the rebase/);
    expect(startError.closest('[role="alert"]')?.textContent).toContain('disk full');
    expect(screen.getByText(/Rebase failed at “Fetching PR head”/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' }).hasAttribute('disabled')).toBe(false);
  });

  it('flags drafts whose lines no longer match in the queue, and does not count them as posted', async () => {
    stubApi(session, [
      draft({ id: 1, stale: true, body: 'about a8' }),
      draft({ id: 2, line: 5, anchoredSha: OLD }),
    ]);
    renderSession();

    const queue = await screen.findByRole('list', { name: 'Draft queue' });
    const [flagged, fine] = await within(queue).findAllByRole('listitem');
    if (!flagged || !fine) throw new Error('expected two drafts in the queue');
    expect(flagged.textContent).toContain('Lines changed in the new commits');
    expect(fine.textContent).not.toContain('Lines changed');
    expect(screen.getByText(/1 of 2 drafts will be posted/)).toBeTruthy();
    // The header's Drafts badge counts the same way.
    expect(screen.getByRole('button', { name: /^Drafts/ }).textContent).toBe('Drafts 1/2');
  });
});
