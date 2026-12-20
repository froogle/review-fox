import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Draft } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aSession } from '../testing/builders';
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

function stubApi({
  drafts = DRAFTS,
  summary = 'S',
  consolidate,
}: { drafts?: Draft[]; summary?: string; consolidate?: () => Promise<Response> } = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/files') return Response.json([aChangedFile()]);
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(drafts);
    if (url === '/api/sessions/1/consolidated-preview' && method === 'POST')
      return consolidate ? consolidate() : Response.json(previewOf(drafts, summary));
    if (url === '/api/sessions/1/post-preview') return Response.json(previewOf(drafts, 'P'));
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

const plainLoads = (f: ReturnType<typeof stubApi>) =>
  callsTo(f, '/api/sessions/1/post-preview', 'GET');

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
});
