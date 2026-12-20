import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type Draft, parseApiJson } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';

vi.mock('../code/DiffEditor', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }));

beforeEach(() => {
  localStorage.clear();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

const acceptedUserDraft = (over: Partial<Draft>): Draft =>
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

const DRAFTS = [acceptedUserDraft({ id: 7, body: 'Why uppercase?' })];

const previewOf = (drafts: Draft[], body: string) => ({
  comments: drafts
    .filter((d) => d.state === 'accepted')
    .map((d) => ({
      path: d.file,
      line: d.line,
      endLine: d.endLine,
      body: d.body,
      draftIds: [d.id],
    })),
  body,
  summaryDraftIds: [],
  followUps: [],
  ownPr: false,
});

let serverDrafts: Draft[] = [];

function stubApi({
  drafts = DRAFTS,
  summary = 'S',
  consolidate,
}: { drafts?: Draft[]; summary?: string; consolidate?: () => Promise<Response> } = {}) {
  serverDrafts = drafts;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/files') return Response.json([aChangedFile()]);
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(serverDrafts);
    const patched = /^\/api\/sessions\/1\/drafts\/(\d+)$/.exec(url);
    if (patched && method === 'PATCH') {
      const id = Number(patched[1]);
      const change = parseApiJson<Partial<Draft>>(typeof init?.body === 'string' ? init.body : '');
      serverDrafts = serverDrafts.map((d) => (d.id === id ? { ...d, ...change } : d));
      return Response.json(serverDrafts.find((d) => d.id === id));
    }
    if (url === '/api/sessions/1/consolidated-preview' && method === 'POST')
      return consolidate ? consolidate() : Response.json(previewOf(serverDrafts, summary));
    if (url === '/api/sessions/1/post-preview') return Response.json(previewOf(serverDrafts, 'P'));
    if (url === '/api/sessions/1/posted-reviews' && method === 'GET') return Response.json([]);
    if (url === '/api/sessions/1/remote-head')
      return Response.json({ headSha: NEW_HEAD, changed: true });
    if (url === '/api/sessions/1/rebase' && method === 'POST') {
      serverDrafts = serverDrafts.map((d) => (d.id === 7 ? { ...d, line: 5, endLine: 5 } : d));
      return Response.json({ ...session, headSha: NEW_HEAD });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const callsTo = (f: ReturnType<typeof stubApi>, url: string, method = 'POST') =>
  f.mock.calls.filter(([u, init]) => u === url && (init?.method ?? 'GET') === method);
const consolidations = (f: ReturnType<typeof stubApi>) =>
  callsTo(f, '/api/sessions/1/consolidated-preview');
const plainLoads = (f: ReturnType<typeof stubApi>) =>
  callsTo(f, '/api/sessions/1/post-preview', 'GET');

const session = aSession();
const NEW_HEAD = 'c'.repeat(40);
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

async function reloadDrafts(drafts: Draft[]) {
  serverDrafts = drafts;
  const loads = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([u, init]) => u === '/api/sessions/1/drafts' && (init?.method ?? 'GET') === 'GET',
      ).length;
  const before = loads();
  FakeEventSource.all.emit('run', aRun({ status: 'done' }));
  await waitFor(() => expect(loads()).toBeGreaterThan(before));
  await act(async () => {});
}

const CHANGED =
  'The drafts changed since this preview was built. Rebuild preview to include the changes.';
const MOVED =
  'The session moved to new commits since this preview was built. Rebuild preview before posting.';
const movedNotice = () => within(dialog()).queryByText(MOVED);
const changedNotice = () => within(dialog()).queryByText(CHANGED);
const postButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Post review' });

async function buildThenClose(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Post review…' }));
  await summary();
  await user.keyboard('{Escape}');
}

async function reopen(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Post review…' }));
  await summary();
}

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

  it('keeps the edit and the Polish mine too tick when the drafts panel is hidden and shown', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderSession();

    await user.click(await screen.findByLabelText('Polish mine too'));
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /^Drafts/ }));
    expect(screen.queryByRole('complementary', { name: 'Drafts' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Drafts/ }));

    expect(screen.getByLabelText<HTMLInputElement>('Polish mine too').checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    expect((await summary()).value).toBe('S extra');
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('keeps an unconsolidated preview from Skip just the same', async () => {
    const fetchMock = stubApi({ consolidate: () => new Promise(() => {}) });
    const user = userEvent.setup();
    renderSession();

    await user.click(await screen.findByRole('button', { name: 'Post review…' }));
    await user.click(await screen.findByRole('button', { name: /Skip/ }));
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect((await summary()).value).toBe('P extra');
    expect(plainLoads(fetchMock)).toHaveLength(1);
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  it('keeps an unconsolidated preview chosen after consolidation failed', async () => {
    const fetchMock = stubApi({
      consolidate: async () => Response.json({ error: 'Claude failed' }, { status: 502 }),
    });
    const user = userEvent.setup();
    renderSession();

    await user.click(await screen.findByRole('button', { name: 'Post review…' }));
    await user.click(await screen.findByRole('button', { name: 'Use unconsolidated preview' }));
    await user.type(await summary(), ' extra');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect((await summary()).value).toBe('P extra');
    expect(plainLoads(fetchMock)).toHaveLength(1);
    expect(consolidations(fetchMock)).toHaveLength(1);
  });

  describe('says when the drafts changed since the preview was built, and still lets you post', () => {
    const suggestion = acceptedUserDraft({
      id: 8,
      origin: 'agent',
      state: 'suggested',
      body: 'Agent note',
    });
    const followUp = acceptedUserDraft({
      id: 9,
      body: 'It still stands.',
      followUp: { threadNodeId: 'PRRT_1', commentId: '102' },
    });
    const cases: [string, (ds: Draft[]) => Draft[]][] = [
      ['a draft discarded', (ds) => ds.map((d) => (d.id === 7 ? { ...d, state: 'discarded' } : d))],
      [
        'only a suggested fix edited',
        (ds) => ds.map((d) => (d.id === 7 ? { ...d, suggestedFix: 'x()' } : d)),
      ],
      [
        'a draft made stale by a rebase',
        (ds) => ds.map((d) => (d.id === 7 ? { ...d, stale: true } : d)),
      ],
      ['a follow-up edited', (ds) => ds.map((d) => (d.id === 9 ? { ...d, body: 'Changed.' } : d))],
      [
        'a follow-up discarded',
        (ds) => ds.map((d) => (d.id === 9 ? { ...d, state: 'discarded' } : d)),
      ],
      [
        'a follow-up added',
        (ds) => [
          ...ds,
          { ...followUp, id: 10, followUp: { threadNodeId: 'PRRT_2', commentId: '5' } },
        ],
      ],
    ];
    it.each(cases)('%s', async (_, change) => {
      const drafts = [...DRAFTS, suggestion, followUp];
      stubApi({ drafts });
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await reloadDrafts(change(drafts));
      await reopen(user);

      expect(changedNotice()).toBeTruthy();
      expect(postButton().disabled).toBe(false);
    });

    it('a draft accepted in the panel', async () => {
      stubApi({ drafts: [...DRAFTS, suggestion] });
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await user.click(await screen.findByRole('button', { name: 'Accept' }));
      await reopen(user);

      expect(changedNotice()).toBeTruthy();
      expect(postButton().disabled).toBe(false);
    });

    it('Polish mine too ticked after a consolidated build', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await user.click(screen.getByLabelText('Polish mine too'));
      await reopen(user);

      expect(changedNotice()).toBeTruthy();
    });

    it('a draft accepted while the preview was being built', async () => {
      let resolve!: (r: Response) => void;
      stubApi({ consolidate: () => new Promise((r) => (resolve = r)) });
      const user = userEvent.setup();
      renderSession();
      await user.click(await screen.findByRole('button', { name: 'Post review…' }));
      await screen.findByText(/Consolidating drafts with Claude/);

      await reloadDrafts([...DRAFTS, acceptedUserDraft({ id: 11, body: 'Late' })]);
      resolve(Response.json(previewOf(DRAFTS, 'S')));
      await summary();

      expect(changedNotice()).toBeTruthy();
    });
  });

  it('shows no notice when the same drafts reload in another order', async () => {
    const drafts = [...DRAFTS, acceptedUserDraft({ id: 12, line: 3, body: 'Second' })];
    stubApi({ drafts });
    const user = userEvent.setup();
    renderSession();
    await buildThenClose(user);

    await reloadDrafts(drafts.toReversed());
    await reopen(user);

    expect(changedNotice()).toBeNull();
  });

  it('shows no notice on a plain preview when Polish mine too is ticked after it was built', async () => {
    stubApi({ consolidate: () => new Promise(() => {}) });
    const user = userEvent.setup();
    renderSession();
    await user.click(await screen.findByRole('button', { name: 'Post review…' }));
    await user.click(await screen.findByRole('button', { name: /Skip/ }));
    await summary();
    await user.keyboard('{Escape}');

    await user.click(screen.getByLabelText('Polish mine too'));
    await reopen(user);

    expect(changedNotice()).toBeNull();
  });

  describe('refuses to post a preview whose comments would land on the wrong lines', () => {
    it('after a rebase to new commits', async () => {
      const fetchMock = stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await act(async () => {
        window.dispatchEvent(new Event('focus'));
      });
      await user.click(await screen.findByRole('button', { name: 'Rebase session' }));
      await waitFor(() => expect(callsTo(fetchMock, '/api/sessions/1/rebase')).toHaveLength(1));
      await reopen(user);

      expect(movedNotice()).toBeTruthy();
      expect(changedNotice()).toBeNull();
      expect(postButton().disabled).toBe(true);
    });

    it('after a draft in the preview moved to other lines on the same head', async () => {
      stubApi();
      const user = userEvent.setup();
      renderSession();
      await buildThenClose(user);

      await reloadDrafts(DRAFTS.map((d) => ({ ...d, line: 3, endLine: 3 })));
      await reopen(user);

      expect(movedNotice()).toBeTruthy();
      expect(postButton().disabled).toBe(true);
    });
  });
});
