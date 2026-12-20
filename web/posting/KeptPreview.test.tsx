import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Draft } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';

// The review preview is kept for the session when the posting dialog closes (#15), on the session
// screen as a user meets it: a fake server holds the drafts and answers the preview and posting.
vi.mock('../code/DiffEditor', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }));

beforeEach(() => {
  localStorage.clear();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

// An accepted comment the user wrote.
const draft = (over: Partial<Draft>): Draft =>
  aDraft({
    origin: 'user',
    agentRunId: null,
    severity: null,
    agentKey: null,
    agentName: null,
    state: 'accepted',
    file: 'src/app.ts',
    line: 2,
    endLine: 2,
    body: 'note',
    ...over,
  });

const DRAFTS = [draft({ id: 7, body: 'Why uppercase?' })];

function stubApi({ drafts = DRAFTS, summary = 'S' }: { drafts?: Draft[]; summary?: string } = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/files') return Response.json([aChangedFile()]);
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(drafts);
    if (url === '/api/sessions/1/consolidated-preview' && method === 'POST') {
      return Response.json({
        comments: drafts
          .filter((d) => d.state === 'accepted')
          .map((d) => ({
            path: d.file,
            line: d.line,
            endLine: d.endLine,
            body: d.body,
            draftIds: [d.id],
          })),
        body: summary,
        summaryDraftIds: [],
        followUps: [],
        ownPr: false,
      });
    }
    if (url === '/api/sessions/1/posted-reviews' && method === 'GET') return Response.json([]);
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const callsTo = (f: ReturnType<typeof stubApi>, url: string, method = 'POST') =>
  f.mock.calls.filter(([u, init]) => u === url && (init?.method ?? 'GET') === method);
const consolidations = (f: ReturnType<typeof stubApi>) =>
  callsTo(f, '/api/sessions/1/consolidated-preview');

const session = aSession();
const renderSession = () =>
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

const dialog = () => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Post review' });
const summary = () => screen.findByLabelText<HTMLTextAreaElement>('Review summary');

describe('the kept review preview (#15)', () => {
  it('opens again after Cancel with the edited summary and the same comments, without consolidating again', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderSession();

    await user.click(await screen.findByRole('button', { name: 'Post review…' }));
    await user.type(await summary(), ' extra');
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect((await summary()).value).toBe('S extra');
    expect(within(dialog()).getByText('Why uppercase?')).toBeTruthy();
    expect(consolidations(fetchMock)).toHaveLength(1);
  });
});
