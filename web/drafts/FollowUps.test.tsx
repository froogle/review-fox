import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AgentRun,
  type Draft,
  parseApiJson,
  type ReviewThread,
  type ReviewThreadList,
  type ThreadReplyResult,
} from '../api';
import { SessionView } from '../session/SessionView';
import { unloadBlocked } from '../testing/beforeUnload';
import { aChangedFile, aDraft, aRun, aSession, aThread } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';

// The Follow-ups tab (#80): the threads to answer, read-only, each with its follow-up draft.

vi.mock('../code/DiffEditor', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }));

const prSession = aSession();
const renderSession = (session = prSession) =>
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

const comment = (id: string, author: string, body: string) => ({
  id,
  author,
  body,
  createdAt: '2026-11-27T10:00:00Z',
  url: `https://github.com/acme/widgets/pull/7#discussion_r${id}`,
});

const thread = (nodeId: string, rootId: string, over: Partial<ReviewThread> = {}): ReviewThread =>
  aThread({
    id: rootId,
    nodeId,
    line: 2,
    comments: [comment(rootId, 'me', `Rename x (${nodeId})`), comment(`${rootId}1`, 'bob', 'No')],
    ...over,
  });

// A comment the user wrote, unless told otherwise.
const draft = (over: Partial<Draft>): Draft =>
  aDraft({
    origin: 'user',
    agentRunId: null,
    severity: null,
    agentKey: null,
    agentName: null,
    state: 'accepted',
    body: 'note',
    ...over,
  });

// A suggested follow-up answering the bob reply in `t`.
const followUp = (id: number, t: ReviewThread, body: string): Draft =>
  draft({
    id,
    origin: 'agent',
    agentKey: 'follow-up',
    agentName: 'Follow-up',
    state: 'suggested',
    onDiff: false,
    body,
    followUp: { threadNodeId: t.nodeId ?? '', commentId: `${t.id}1` },
    thread: {
      missing: false,
      url: t.comments[0]?.url ?? '',
      path: t.path,
      line: t.line,
      startLine: t.startLine,
      fileLevel: t.fileLevel,
      resolved: t.resolved,
      outdated: t.outdated,
      comments: t.comments,
      answering: `${t.id}1`,
    },
  });

// A fake server: the drafts (PATCH applies), the review-threads list as given, and the answers to
// a reply (#81) and a resolve (#82).
function stubApi(
  drafts: Draft[],
  list: ReviewThreadList | null,
  reply: () => Response = () => new Response('not found', { status: 404 }),
  resolve: () => Response = () => new Response('not found', { status: 404 }),
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/files') return Response.json([]);
    if (/^\/api\/sessions\/1\/threads\/[^/]+\/reply$/.test(url)) return reply();
    if (/^\/api\/sessions\/1\/threads\/[^/]+\/resolve$/.test(url)) return resolve();
    if (url === '/api/sessions/1/review-threads' && list) return Response.json(list);
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(drafts);
    const m = /^\/api\/sessions\/1\/drafts\/(\d+)$/.exec(url);
    const d = m && drafts.find((x) => x.id === Number(m[1]));
    if (d && method === 'PATCH' && typeof init?.body === 'string') {
      Object.assign(d, parseApiJson<Partial<Draft>>(init.body));
      return Response.json(d);
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const listOf = (toAnswer: ReviewThread[], error: string | null = null): ReviewThreadList => ({
  threads: toAnswer,
  toAnswer,
  error,
});

const panel = () => screen.getByRole('region', { name: 'Drafts' });

describe('Follow-ups tab (#80)', () => {
  const a = thread('PRRT_a', '10');
  const b = thread('PRRT_b', '20', { outdated: true });

  it('shows Drafts and Follow-ups tabs with counts, Drafts first and selected', async () => {
    stubApi([draft({ id: 4, body: 'mine' }), followUp(7, a, 'Fair point')], listOf([a, b]));
    renderSession();

    const tabs = within(await screen.findByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
      ['Drafts (1)', 'true'],
      ['Follow-ups (2)', 'false'],
    ]);
    const shown = screen.getByRole('tabpanel');
    expect(within(shown).getByRole('list', { name: 'Draft queue' }).textContent).toContain('mine');
  });

  it('lists each thread to answer with its comments, outdated marker, GitHub link and follow-up draft', async () => {
    const fetchMock = stubApi([followUp(7, a, 'Fair point')], listOf([a, b]));
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (2)' }));

    expect(screen.getByRole('tab', { name: 'Follow-ups (2)' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    const items = within(screen.getByRole('list', { name: 'Threads to answer' })).getAllByRole(
      'listitem',
      { name: /^Thread / },
    );
    expect(items).toHaveLength(2);
    const [first, second] = items;
    if (!first || !second) throw new Error('expected two threads');
    expect(first.textContent).toContain('Rename x (PRRT_a)');
    expect(first.textContent).toContain('No');
    expect(within(first).queryByText('outdated')).toBeNull();
    expect(within(second).getByText('outdated')).toBeTruthy();
    const link = within(first).getByRole('link', { name: 'View thread on GitHub' });
    expect(link.getAttribute('href')).toBe(a.comments[0]?.url);
    expect(link.getAttribute('rel')).toContain('noopener');
    // The follow-up draft sits under its thread, with the existing controls.
    expect(first.textContent).toContain('Fair point');
    const firstFollowUps = within(first).getByRole('list', { name: 'Follow-up drafts' });
    await userEvent.click(within(firstFollowUps).getByRole('button', { name: 'Add to review' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/7',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ state: 'accepted' }) }),
    );
    expect(second.textContent).not.toContain('Fair point');
  });

  it("labels the agent's follow-up Add to review, leaving the thread box's Accept the only Accept in the thread", async () => {
    stubApi([followUp(7, a, 'Fair point')], listOf([a]));
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));

    const item = screen.getByRole('listitem', { name: /^Thread / });
    const card = within(item).getByRole('list', { name: 'Follow-up drafts' });
    expect(within(card).getByRole('button', { name: 'Add to review' })).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(within(item).getAllByRole('button', { name: 'Accept' })).toHaveLength(1);
  });

  it('warns while a follow-up draft edit has changed text, and not once it is saved', async () => {
    stubApi([followUp(7, a, 'Fair point')], listOf([a, b]));
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (2)' }));
    const [first] = within(screen.getByRole('list', { name: 'Threads to answer' })).getAllByRole(
      'listitem',
      { name: /^Thread / },
    );
    if (!first) throw new Error('no thread');

    await userEvent.click(within(first).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(first).getByRole('textbox', { name: 'Edit draft' }), ' indeed');
    expect(unloadBlocked()).toBe(true);

    await userEvent.click(within(first).getByRole('button', { name: 'Save' }));
    await within(first).findByText('Fair point indeed');
    expect(unloadBlocked()).toBe(false);
  });

  it('keeps a follow-up draft edit open with its text across switching to Drafts and back (#31)', async () => {
    stubApi([followUp(7, a, 'Fair point')], listOf([a, b]));
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (2)' }));
    const firstThread = () => {
      const [first] = within(screen.getByRole('list', { name: 'Threads to answer' })).getAllByRole(
        'listitem',
        { name: /^Thread / },
      );
      if (!first) throw new Error('no thread');
      return first;
    };

    await userEvent.click(within(firstThread()).getByRole('button', { name: 'Edit' }));
    await userEvent.type(
      within(firstThread()).getByRole('textbox', { name: 'Edit draft' }),
      ' indeed',
    );
    await userEvent.click(screen.getByRole('tab', { name: /^Drafts/ }));
    expect(screen.queryByRole('list', { name: 'Threads to answer' })).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: /^Follow-ups/ }));

    const box = within(firstThread()).getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Edit draft',
    });
    expect(box.value).toBe('Fair point indeed');
  });

  it('does not warn with nothing typed, on the Follow-ups tab or in the code view', async () => {
    const api = stubApi([followUp(7, a, 'Fair point')], listOf([a, b]));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url === '/api/sessions/1/files' ? Response.json([aChangedFile()]) : api(url, init),
    );
    renderSession();
    const followUps = await screen.findByRole('tab', { name: 'Follow-ups (2)' });
    expect(unloadBlocked()).toBe(false);

    await userEvent.click(followUps);
    expect(unloadBlocked()).toBe(false);

    const codeView = screen.getByRole<HTMLButtonElement>('button', { name: 'Code view' });
    await vi.waitFor(() => expect(codeView.disabled).toBe(false));
    await userEvent.click(codeView);
    expect(screen.getByRole('main').className).toContain('full');
    expect(unloadBlocked()).toBe(false);
  });

  it('keeps listed follow-ups off the Drafts tab, leaves unlisted ones there, and counts both', async () => {
    const gone = thread('PRRT_gone', '30');
    stubApi(
      [
        draft({ id: 4, body: 'mine' }),
        followUp(7, a, 'Fair point'),
        followUp(8, gone, 'Old answer'),
      ],
      listOf([a]),
    );
    renderSession();

    const tabs = within(await screen.findByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Drafts (2)', 'Follow-ups (1)']);
    const drafts = screen.getByRole('tabpanel');
    const section = within(drafts).getByRole('region', { name: 'Follow-ups (1)' });
    expect(section.textContent).toContain('Old answer');
    expect(drafts.textContent).not.toContain('Fair point');
    expect(screen.getByText(/drafts will be posted/).textContent).toBe(
      '1 of 3 drafts will be posted',
    );
  });

  it('keeps the publish count and the post footer in view on either tab, outside the tabs', async () => {
    stubApi([draft({ id: 4, body: 'mine' }), followUp(7, a, 'Fair point')], listOf([a]));
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));

    const count = screen.getByText(/drafts will be posted/);
    expect(count.textContent).toBe('1 of 2 drafts will be posted');
    expect(screen.getByRole('tabpanel').contains(count)).toBe(false);
    expect(within(panel()).getByRole('button', { name: /Post review/ })).toBeTruthy();

    await userEvent.click(screen.getByRole('tab', { name: 'Drafts (1)' }));
    expect(screen.getAllByText(/drafts will be posted/)).toHaveLength(1);
  });

  it('shows the error on the Follow-ups tab when the threads could not be refreshed', async () => {
    stubApi([], listOf([], 'GitHub is down'));
    renderSession();

    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (0)' }));
    expect(within(screen.getByRole('tabpanel')).getByRole('alert').textContent).toContain(
      'GitHub is down',
    );
  });

  it('shows no tabs without threads to answer, or when the threads could not be fetched', async () => {
    stubApi([followUp(7, a, 'Fair point')], listOf([]));
    renderSession();
    await within(panel()).findByRole('region', { name: 'Follow-ups (1)' });
    expect(screen.queryByRole('tablist')).toBeNull();
    cleanup();

    stubApi([followUp(7, a, 'Fair point')], null);
    renderSession();
    await within(panel()).findByRole('region', { name: 'Follow-ups (1)' });
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('shows no tabs on a local session', async () => {
    const fetchMock = stubApi([draft({ id: 4, body: 'mine' })], listOf([a]));
    renderSession({ ...prSession, kind: 'local', prNumber: 0 });
    await within(panel()).findByText('mine');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/sessions/1/review-threads')).toBe(
      false,
    );
  });
});

describe('Comment on a thread to answer (#81)', () => {
  const a = thread('PRRT_a', '10');
  // `a` after the reply: the new comment is the viewer's.
  const answered: ReviewThread = { ...a, comments: [...a.comments, comment('12', 'me', 'Done.')] };
  const replied = (warning: string | null = null): ThreadReplyResult => ({
    ...listOf([answered]),
    warning,
  });

  async function openThread(reply: () => Response) {
    const fetchMock = stubApi([], listOf([a]), reply);
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    const item = within(screen.getByRole('list', { name: 'Threads to answer' })).getByRole(
      'listitem',
      { name: /^Thread / },
    );
    return {
      fetchMock,
      item,
      box: within(item).getByRole<HTMLTextAreaElement>('textbox', { name: 'Your reply' }),
      button: within(item).getByRole<HTMLButtonElement>('button', { name: 'Comment' }),
    };
  }

  it('grows the reply box with its text', async () => {
    const { box } = await openThread(() => Response.json(replied()));
    expect(box.classList.contains('autogrow')).toBe(true);
  });

  it('starts with an empty box and Comment disabled until there is text', async () => {
    const { box, button } = await openThread(() => Response.json(replied()));
    expect(box.value).toBe('');
    expect(button.disabled).toBe(true);
    await userEvent.type(box, ' '.repeat(3));
    expect(button.disabled).toBe(true);
    await userEvent.type(box, 'Done.');
    expect(button.disabled).toBe(false);
  });

  it('posts the text as typed, then clears the box and shows the new thread list', async () => {
    const { fetchMock, box, button } = await openThread(() => Response.json(replied()));
    await userEvent.type(box, ' Done.');
    const draftLoads = () =>
      fetchMock.mock.calls.filter(([url]) => url === '/api/sessions/1/drafts').length;
    const loadsBefore = draftLoads();

    await userEvent.click(button);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/threads/PRRT_a/reply',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ body: ' Done.' }) }),
    );
    const item = await screen.findByRole('listitem', { name: /^Thread / });
    await within(item).findByText('Done.');
    expect(
      within(item).getByRole<HTMLTextAreaElement>('textbox', { name: 'Your reply' }).value,
    ).toBe('');
    expect(within(item).queryByRole('alert')).toBeNull();
    expect(draftLoads()).toBeGreaterThan(loadsBefore);
  });

  it('shows the error on the thread and keeps the text when the reply fails', async () => {
    const { item, box, button } = await openThread(() =>
      Response.json({ error: 'GitHub did not post the reply: Not allowed' }, { status: 502 }),
    );
    await userEvent.type(box, 'Done.');

    await userEvent.click(button);

    expect((await within(item).findByRole('alert')).textContent).toContain(
      'GitHub did not post the reply: Not allowed',
    );
    expect(box.value).toBe('Done.');
    expect(button.disabled).toBe(false);
  });

  it('clears the box and shows the warning on the thread when the reply exists but is not published', async () => {
    const warning = 'Your reply went into your pending review on GitHub.';
    const { item, box, button } = await openThread(() => Response.json(replied(warning)));
    await userEvent.type(box, 'Done.');

    await userEvent.click(button);

    expect((await within(item).findByRole('alert')).textContent).toContain(warning);
    expect(box.value).toBe('');
  });
});

describe('Resolve a thread to answer (#82)', () => {
  const a = thread('PRRT_a', '10');
  const b = thread('PRRT_b', '20', { path: 'src/other.ts' });
  // `a` after the reply: the new comment is the viewer's.
  const answered: ReviewThread = { ...a, comments: [...a.comments, comment('12', 'me', 'Done.')] };
  const replied = (warning: string | null = null): ThreadReplyResult => ({
    ...listOf([answered, b]),
    warning,
  });
  const failed = (error: string) => () => Response.json({ error }, { status: 502 });

  async function openThread(
    reply: () => Response,
    resolve: () => Response,
    toAnswer: ReviewThread[] = [a, b],
  ) {
    const fetchMock = stubApi([], listOf(toAnswer), reply, resolve);
    renderSession();
    await userEvent.click(
      await screen.findByRole('tab', { name: `Follow-ups (${toAnswer.length})` }),
    );
    const item = screen.getByRole('listitem', { name: 'Thread by me on src/app.ts:2' });
    const actions = () =>
      fetchMock.mock.calls
        .map(([url]) => url)
        .filter((url) => /threads\/PRRT_a\/(reply|resolve)$/.test(url))
        .map((url) => url.replace(/^.*\//, ''));
    const draftLoads = () =>
      fetchMock.mock.calls.filter(([url]) => url === '/api/sessions/1/drafts').length;
    return {
      fetchMock,
      item,
      actions,
      draftLoads,
      box: within(item).getByRole<HTMLTextAreaElement>('textbox', { name: 'Your reply' }),
      acceptButton: within(item).getByRole<HTMLButtonElement>('button', { name: 'Accept' }),
    };
  }
  const gone = () =>
    expect(screen.queryByRole('listitem', { name: 'Thread by me on src/app.ts:2' })).toBeNull();

  it('offers Accept, as the primary button, then Comment, and no Resolve', async () => {
    const { item } = await openThread(
      () => Response.json(replied()),
      () => Response.json(listOf([b])),
    );

    const box = within(item).getByRole('textbox', { name: 'Your reply' }).parentElement;
    if (!box) throw new Error('expected the reply box');
    const names = within(box)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(names).toEqual(['Accept', 'Comment']);
    expect(within(box).getByRole('button', { name: 'Accept' }).className).toContain('btn-primary');
    expect(within(item).queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('only resolves when the box is empty, then shows the new list and reloads the drafts', async () => {
    const { fetchMock, actions, draftLoads, acceptButton } = await openThread(
      () => Response.json(replied()),
      () => Response.json(listOf([b])),
    );
    const loadsBefore = draftLoads();

    await userEvent.click(acceptButton);

    await vi.waitFor(gone);
    expect(actions()).toEqual(['resolve']);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/threads/PRRT_a/resolve',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(draftLoads()).toBeGreaterThan(loadsBefore);
  });

  it('only resolves when the box holds only whitespace', async () => {
    const { actions, box, acceptButton } = await openThread(
      () => Response.json(replied()),
      () => Response.json(listOf([b])),
    );
    await userEvent.type(box, '  ');

    await userEvent.click(acceptButton);

    await vi.waitFor(gone);
    expect(actions()).toEqual(['resolve']);
  });

  it('posts the text as a reply, then resolves', async () => {
    const { fetchMock, actions, box, acceptButton } = await openThread(
      () => Response.json(replied()),
      () => Response.json(listOf([b])),
    );
    await userEvent.type(box, 'Done.');

    await userEvent.click(acceptButton);

    await vi.waitFor(gone);
    expect(actions()).toEqual(['reply', 'resolve']);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/threads/PRRT_a/reply',
      expect.objectContaining({ body: JSON.stringify({ body: 'Done.' }) }),
    );
  });

  it('keeps the text and does not resolve when the reply fails', async () => {
    const { item, actions, box, acceptButton } = await openThread(
      failed('GitHub did not post the reply: Not allowed'),
      () => Response.json(listOf([b])),
    );
    await userEvent.type(box, 'Done.');

    await userEvent.click(acceptButton);

    expect((await within(item).findByRole('alert')).textContent).toContain(
      'GitHub did not post the reply: Not allowed',
    );
    expect(box.value).toBe('Done.');
    expect(actions()).toEqual(['reply']);
  });

  it('clears the box when the reply posts but the resolve fails, shows the reply, and offers Retry resolve, which only resolves', async () => {
    let resolves = 0;
    const { item, actions, box, acceptButton } = await openThread(
      () => Response.json(replied()),
      () =>
        resolves++ === 0
          ? failed('GitHub did not resolve the thread: Not allowed')()
          : Response.json(listOf([b])),
    );
    await userEvent.type(box, 'Done.');

    await userEvent.click(acceptButton);

    expect((await within(item).findByRole('alert')).textContent).toContain(
      'GitHub did not resolve the thread: Not allowed',
    );
    expect(box.value).toBe('');
    await within(item).findByText('Done.'); // the reply's list, which still lists the thread
    await userEvent.type(box, 'Unsent');

    await userEvent.click(within(item).getByRole('button', { name: 'Retry resolve' }));

    await vi.waitFor(gone);
    expect(actions()).toEqual(['reply', 'resolve', 'resolve']);
  });

  it("keeps the reply's warning in view when resolving the last thread removes the tabs", async () => {
    const warning = 'Your reply went into your pending review on GitHub.';
    const { box, acceptButton } = await openThread(
      () => Response.json({ ...listOf([answered]), warning }),
      () => Response.json(listOf([])),
      [a],
    );
    await userEvent.type(box, 'Done.');

    await userEvent.click(acceptButton);

    await vi.waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
    expect(within(panel()).getByRole('status').textContent).toContain(warning);
  });
});

describe('Accept on a thread whose follow-up is added to the review', () => {
  const a = thread('PRRT_a', '10');
  const held = 'Your added reply goes out with the review. Undo it to resolve the thread now.';

  async function openThread(state: Draft['state']) {
    const fetchMock = stubApi(
      [{ ...followUp(7, a, 'Fair point'), state }],
      listOf([a]),
      () => Response.json({ ...listOf([a]), warning: null }),
      () => Response.json(listOf([])),
    );
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    const item = screen.getByRole('listitem', { name: 'Thread by me on src/app.ts:2' });
    const followUps = within(item).getByRole('list', { name: 'Follow-up drafts' });
    const sent = (action: string) =>
      fetchMock.mock.calls.filter(([url]) => url === `/api/sessions/1/threads/PRRT_a/${action}`);
    return {
      item,
      followUps,
      sent,
      accept: () => within(item).getByRole<HTMLButtonElement>('button', { name: 'Accept' }),
    };
  }

  it('disables Accept with a line saying why once the follow-up is added, and Comment still posts', async () => {
    const { item, followUps, sent, accept } = await openThread('suggested');
    expect(accept().disabled).toBe(false);
    expect(within(item).queryByText(held)).toBeNull();

    await userEvent.click(within(followUps).getByRole('button', { name: 'Add to review' }));

    await vi.waitFor(() => expect(accept().disabled).toBe(true));
    expect(within(item).getByText(held)).toBeTruthy();
    await userEvent.click(accept());
    expect(sent('resolve')).toHaveLength(0);
    await userEvent.type(within(item).getByRole('textbox', { name: 'Your reply' }), 'Done.');
    await userEvent.click(within(item).getByRole('button', { name: 'Comment' }));
    await vi.waitFor(() => expect(sent('reply')).toHaveLength(1));
    expect(sent('reply')[0]?.[1]).toEqual(
      expect.objectContaining({ body: JSON.stringify({ body: 'Done.' }) }),
    );
    expect(sent('resolve')).toHaveLength(0);
  });

  it('enables Accept again, without the line, when the added follow-up is undone', async () => {
    const { item, followUps, accept } = await openThread('accepted');
    expect(accept().disabled).toBe(true);

    await userEvent.click(within(followUps).getByRole('button', { name: 'Undo' }));

    await vi.waitFor(() => expect(accept().disabled).toBe(false));
    expect(within(item).queryByText(held)).toBeNull();
  });
});

describe('Drafts panel keys follow the open tab (#83)', () => {
  const a = thread('PRRT_a', '10');
  const b = thread('PRRT_b', '20');
  const c = thread('PRRT_c', '30');
  // Thread a has two follow-ups, b none (skipped), c one; 4 is a suggestion on the Drafts tab.
  const drafts = () => [
    draft({ id: 4, origin: 'agent', agentRunId: 5, state: 'suggested', body: 'Finding' }),
    followUp(7, a, 'First'),
    followUp(8, a, 'Second'),
    followUp(9, c, 'Third'),
  ];
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {}; // jsdom has none; the queue scrolls to the current draft
  });
  const patches = (f: ReturnType<typeof stubApi>) =>
    f.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  // The card marked current in the open tab, and its id.
  const current = () =>
    within(screen.getByRole('tabpanel'))
      .queryAllByRole('listitem')
      .find((li) => li.getAttribute('aria-current') === 'true');
  const currentId = () => current()?.dataset['draftId'] ?? null;
  const openFollowUps = async () =>
    userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (3)' }));

  it('j / k step through the listed threads’ follow-ups in listing order, focusing each', async () => {
    stubApi(drafts(), listOf([a, b, c]));
    renderSession();
    await openFollowUps();

    await userEvent.keyboard('j');
    expect(currentId()).toBe('7');
    expect(document.activeElement).toBe(current());
    await userEvent.keyboard('j');
    expect(currentId()).toBe('8');
    await userEvent.keyboard('j');
    expect(currentId()).toBe('9');
    await userEvent.keyboard('j'); // stays on the last
    expect(currentId()).toBe('9');
    expect(document.activeElement).toBe(current());
    await userEvent.keyboard('k');
    expect(currentId()).toBe('8');
  });

  it('a accepts and d discards the selected follow-up, moving on to the next undecided one', async () => {
    const fetchMock = stubApi(drafts(), listOf([a, b, c]));
    renderSession();
    await openFollowUps();
    await userEvent.keyboard('j');

    await userEvent.keyboard('a');
    await vi.waitFor(() => expect(currentId()).toBe('8'));
    await userEvent.keyboard('d');
    await vi.waitFor(() => expect(currentId()).toBe('9'));

    expect(patches(fetchMock).map(([url, init]) => [url, init?.body])).toEqual([
      ['/api/sessions/1/drafts/7', JSON.stringify({ state: 'accepted' })],
      ['/api/sessions/1/drafts/8', JSON.stringify({ state: 'discarded' })],
    ]);
  });

  it('Save on a follow-up accepts it and moves on to the next undecided one', async () => {
    const fetchMock = stubApi(drafts(), listOf([a, b, c]));
    renderSession();
    await openFollowUps();
    await userEvent.keyboard('j');
    const first = current();
    if (!first) throw new Error('no current follow-up');
    expect(screen.getByText('0 of 4 drafts will be posted')).toBeTruthy();

    await userEvent.click(within(first).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(first).getByRole('textbox', { name: 'Edit draft' }), ' indeed');
    await userEvent.click(within(first).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(currentId()).toBe('8'));
    expect(screen.getByText('1 of 4 drafts will be posted')).toBeTruthy();
    expect(first.textContent).toContain('accepted');

    expect(patches(fetchMock).map(([url, init]) => [url, init?.body])).toEqual([
      ['/api/sessions/1/drafts/7', JSON.stringify({ body: 'First indeed', state: 'accepted' })],
    ]);
  });

  it('on the Drafts tab, j / a act on the queue as before, not on the follow-ups', async () => {
    const fetchMock = stubApi(drafts(), listOf([a, b, c]));
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Drafts (1)' }));

    await userEvent.keyboard('j');
    expect(currentId()).toBe('4');
    expect(document.activeElement).toBe(current());
    await userEvent.keyboard('a');

    await vi.waitFor(() =>
      expect(patches(fetchMock).map(([url, init]) => [url, init?.body])).toEqual([
        ['/api/sessions/1/drafts/4', JSON.stringify({ state: 'accepted' })],
      ]),
    );
  });

  it('typing j, k, a or d in a thread’s comment box or a follow-up being edited enters the letter and acts on no draft', async () => {
    const fetchMock = stubApi(drafts(), listOf([a, b, c]));
    renderSession();
    await openFollowUps();
    const [first] = within(screen.getByRole('list', { name: 'Threads to answer' })).getAllByRole(
      'listitem',
      { name: /^Thread / },
    );
    if (!first) throw new Error('no thread');

    const box = within(first).getByRole('textbox', { name: 'Your reply' });
    await userEvent.type(box, 'jkad');
    expect(box).toHaveProperty('value', 'jkad');
    expect(currentId()).toBeNull();

    const [edit] = within(first).getAllByRole('button', { name: 'Edit' }); // on follow-up 7
    if (!edit) throw new Error('no Edit');
    await userEvent.click(edit);
    const editor = within(first).getByRole('textbox', { name: 'Edit draft' });
    await userEvent.type(editor, 'jkad');
    expect(editor).toHaveProperty('value', 'Firstjkad');
    expect(currentId()).toBeNull();

    expect(patches(fetchMock)).toEqual([]);
  });

  it('opens tabs that come back (new commits) on Drafts, with the keys on the queue', async () => {
    const api = stubApi(drafts(), listOf([a]), undefined, () => Response.json(listOf([])));
    // A rebase onto new commits, done at once: the threads are fetched again for the new head.
    const head = 'n'.repeat(40);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/sessions/1/remote-head')
        return Response.json({ headSha: head, changed: true });
      if (url === '/api/sessions/1/rebase') return Response.json({ ...prSession, headSha: head });
      return api(url, init);
    });
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (1)' }));
    const box = screen.getByRole('textbox', { name: 'Your reply' }).parentElement;
    if (!box) throw new Error('expected the reply box');
    await userEvent.click(within(box).getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Rebase session' }));

    const tab = await screen.findByRole('tab', { name: /^Drafts/ });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    tab.focus();
    await userEvent.keyboard('j');
    expect(currentId()).toBe('4');
  });
});

describe('Waiting for agents on the Follow-ups tab (#2)', () => {
  const a = thread('PRRT_a', '10');
  const b = thread('PRRT_b', '20', { path: 'src/other.ts' });
  const HINT = 'Waiting for agents to finish';

  beforeEach(() => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });

  const agentRun = (over: Partial<AgentRun> = {}): AgentRun => aRun({ id: 5, ...over });

  // Replies post; resolves fail.
  async function openThreads(drafts: Draft[] = []) {
    const fetchMock = stubApi(
      drafts,
      listOf([a, b]),
      () => Response.json({ ...listOf([a, b]), warning: null }),
      () => Response.json({ error: 'Not allowed' }, { status: 502 }),
    );
    renderSession();
    await userEvent.click(await screen.findByRole('tab', { name: 'Follow-ups (2)' }));
    const item = screen.getByRole('listitem', { name: 'Thread by me on src/app.ts:2' });
    return {
      fetchMock,
      item,
      box: within(item).getByRole<HTMLTextAreaElement>('textbox', { name: 'Your reply' }),
      button: (name: string) => within(item).getByRole<HTMLButtonElement>('button', { name }),
    };
  }

  it.each([
    ['queued', 'security'],
    ['working', 'security'],
    ['working', 'follow-up'],
  ] as const)(
    'a %s %s agent disables Comment and Accept, with a plain-text hint on every thread',
    async (status, agentKey) => {
      const { box, button } = await openThreads();
      FakeEventSource.all.emit('runs', [agentRun({ status, agentKey })]);
      await userEvent.type(box, 'Done.');

      expect(box.value).toBe('Done.');
      expect(button('Comment').disabled).toBe(true);
      expect(button('Accept').disabled).toBe(true);
      const hints = screen.getAllByText(HINT);
      expect(hints).toHaveLength(2);
      expect(hints.every((h) => h.closest('[role="status"], [aria-live]') === null)).toBe(true);
    },
  );

  it('Retry resolve is disabled, with the hint, when an agent starts after a failed resolve', async () => {
    const { item, box, button } = await openThreads();
    FakeEventSource.all.emit('runs', [agentRun({ status: 'done' })]);
    await userEvent.type(box, 'Done.');
    await userEvent.click(button('Accept'));
    await within(item).findByRole('button', { name: 'Retry resolve' });
    expect(button('Retry resolve').disabled).toBe(false);

    FakeEventSource.all.emit('run', agentRun({ id: 6, status: 'queued' }));

    expect(button('Retry resolve').disabled).toBe(true);
    expect(within(item).getByText(HINT)).toBeTruthy();
  });

  it('the buttons unlock by themselves once every agent is done or failed, keeping the typed text', async () => {
    const { box, button } = await openThreads();
    const style = agentRun({ id: 6, agentKey: 'style', name: 'Style', status: 'queued' });
    FakeEventSource.all.emit('runs', [agentRun(), style]);
    await userEvent.type(box, 'Done.');

    FakeEventSource.all.emit('run', agentRun({ status: 'done', verdict: 'clean' }));
    expect(button('Comment').disabled).toBe(true); // Style is still queued
    expect(button('Accept').disabled).toBe(true);

    FakeEventSource.all.emit('run', { ...style, status: 'error', error: 'Timed out' });
    expect(button('Comment').disabled).toBe(false);
    expect(button('Accept').disabled).toBe(false);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(box.value).toBe('Done.');

    await userEvent.clear(box);
    expect(button('Comment').disabled).toBe(true); // an empty reply still can't be posted
  });

  it('a follow-up draft can still be accepted while an agent runs', async () => {
    const { fetchMock, item } = await openThreads([followUp(7, a, 'Fair point')]);
    FakeEventSource.all.emit('runs', [agentRun()]);

    const followUps = within(item).getByRole('list', { name: 'Follow-up drafts' });
    await userEvent.click(within(followUps).getByRole('button', { name: 'Add to review' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/7',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ state: 'accepted' }) }),
    );
  });
});

describe('Reply boxes are kept for the session (#7)', () => {
  const a = thread('PRRT_a', '10');
  const b = thread('PRRT_b', '20', { path: 'src/other.ts' });
  const A = 'Thread by me on src/app.ts:2';
  const B = 'Thread by me on src/other.ts:2';

  beforeEach(() => localStorage.clear());

  // The session screen over a server whose thread list can change (null: it can't be read) and
  // whose PR always has a newer commit to rebase onto. It opens on the Follow-ups tab.
  async function openSession(
    answer: { reply?: () => Promise<Response>; resolve?: () => Promise<Response> } = {},
  ) {
    const server: { list: ReviewThreadList | null } = { list: listOf([a, b]) };
    const sent: string[] = [];
    let commits = 0;
    const api = stubApi([], null);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/sessions/1/review-threads' && server.list)
        return Response.json(server.list);
      if (url === '/api/sessions/1/files') return Response.json([aChangedFile()]);
      if (url === '/api/sessions/1/remote-head')
        return Response.json({ headSha: `new${commits + 1}`, changed: true });
      if (url === '/api/sessions/1/rebase')
        return Response.json({ ...prSession, headSha: `new${++commits}` });
      const action = /\/threads\/PRRT_a\/(reply|resolve)$/.exec(url)?.[1];
      if (action === 'reply' || action === 'resolve') {
        sent.push(action);
        const response = answer[action];
        if (response) return response();
      }
      return api(url, init);
    });
    renderSession();
    await openFollowUps();
    return { server, sent };
  }

  const openFollowUps = async () =>
    userEvent.click(await screen.findByRole('tab', { name: /^Follow-ups/ }));
  const openDrafts = () => userEvent.click(screen.getByRole('tab', { name: /^Drafts/ }));
  const on = (name: string) => within(screen.getByRole('listitem', { name }));
  const box = (name: string) =>
    on(name).getByRole<HTMLTextAreaElement>('textbox', { name: 'Your reply' });
  const button = (name: string, label: string) =>
    on(name).getByRole<HTMLButtonElement>('button', { name: label });
  const noBoxes = () => expect(screen.queryByRole('textbox', { name: 'Your reply' })).toBeNull();

  async function rebase() {
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Rebase session' }));
  }

  it('keeps each thread’s text when switching to Drafts and back', async () => {
    await openSession();
    await userEvent.type(box(A), 'Half a');
    await userEvent.type(box(B), 'Other');

    await openDrafts();
    noBoxes();
    await openFollowUps();

    expect(box(A).value).toBe('Half a');
    expect(box(B).value).toBe('Other');
  });

  it.each([
    ['switching to the diagram and back', 'Diagram', /^Drafts/],
    ['opening and leaving the full-screen code view', 'Code view', /Back to drafts/],
  ])('keeps the text after %s', async (_, away, back) => {
    vi.stubGlobal('confirm', () => true);
    await openSession();
    await userEvent.type(box(A), 'Half a');

    await userEvent.click(screen.getByRole('button', { name: away }));
    expect(screen.queryByRole('region', { name: 'Drafts' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: back }));
    await openFollowUps();

    expect(box(A).value).toBe('Half a');
  });

  it('keeps the text when new commits take the tabs away and later ones bring them back', async () => {
    const { server } = await openSession();
    await userEvent.type(box(A), 'Half a');

    server.list = null;
    await rebase();
    await vi.waitFor(() => expect(screen.queryByRole('tablist')).toBeNull());
    server.list = listOf([a, b]);
    await rebase();
    await openFollowUps();

    expect(box(A).value).toBe('Half a');
  });

  it('keeps Comment and Accept disabled on coming back mid-send, then empties the box', async () => {
    const reply = Promise.withResolvers<Response>();
    const { sent } = await openSession({ reply: () => reply.promise });
    await userEvent.type(box(A), 'Done.');
    await userEvent.click(button(A, 'Comment'));

    await openDrafts();
    await openFollowUps();
    expect(box(A).value).toBe('Done.');
    expect(button(A, 'Comment').disabled).toBe(true);
    expect(button(A, 'Accept').disabled).toBe(true);
    expect(button(B, 'Accept').disabled).toBe(false);

    reply.resolve(Response.json({ ...listOf([a, b]), warning: null }));
    await vi.waitFor(() => expect(box(A).value).toBe(''));
    await vi.waitFor(() => expect(button(A, 'Accept').disabled).toBe(false));
    expect(sent).toEqual(['reply']);
  });

  it('shows the error, with the text kept, on coming back after a reply failed', async () => {
    const reply = Promise.withResolvers<Response>();
    await openSession({ reply: () => reply.promise });
    await userEvent.type(box(A), 'Done.');
    await userEvent.click(button(A, 'Comment'));

    await openDrafts();
    await act(async () => reply.resolve(Response.json({ error: 'Not allowed' }, { status: 502 })));
    await openFollowUps();

    expect((await on(A).findByRole('alert')).textContent).toContain('Not allowed');
    expect(box(A).value).toBe('Done.');
    expect(button(A, 'Comment').disabled).toBe(false);
  });

  it('keeps the warning and Retry resolve after leaving and coming back', async () => {
    const warning = 'Your reply went into your pending review on GitHub.';
    await openSession({
      reply: async () => Response.json({ ...listOf([a, b]), warning }),
      resolve: async () => Response.json({ error: 'Not allowed' }, { status: 502 }),
    });
    await userEvent.type(box(A), 'Done.');
    await userEvent.click(button(A, 'Accept'));
    await on(A).findByRole('button', { name: 'Retry resolve' });

    await openDrafts();
    await openFollowUps();

    expect(
      on(A)
        .getAllByRole('alert')
        .map((e) => e.textContent),
    ).toEqual([warning, 'Not allowed']);
    expect(button(A, 'Retry resolve').disabled).toBe(false);
  });

  it('empties the box of a thread resolved here that left the list, if the thread comes back', async () => {
    const resolve = Promise.withResolvers<Response>();
    await openSession({ resolve: () => resolve.promise });
    await userEvent.click(button(A, 'Accept'));
    await userEvent.type(box(A), 'Too late');
    await userEvent.type(box(B), 'Other');

    await act(async () => resolve.resolve(Response.json(listOf([b]))));
    await vi.waitFor(() => expect(screen.queryByRole('listitem', { name: A })).toBeNull());
    expect(box(B).value).toBe('Other');
    await rebase();

    await screen.findByRole('listitem', { name: A });
    expect(box(A).value).toBe('');
    expect(button(A, 'Accept').disabled).toBe(false);
    expect(box(B).value).toBe('Other');
  });

  it('keeps the box of a thread still listed after it was resolved', async () => {
    const resolve = Promise.withResolvers<Response>();
    await openSession({ resolve: () => resolve.promise });
    await userEvent.click(button(A, 'Accept'));
    await userEvent.type(box(A), 'Next');

    await act(async () => resolve.resolve(Response.json(listOf([a, b], 'GitHub is down'))));

    await screen.findByText(/GitHub is down/);
    expect(box(A).value).toBe('Next');
    expect(button(A, 'Comment').disabled).toBe(false);
  });

  it('keeps the text of a thread that left the list without being resolved here', async () => {
    const { server } = await openSession();
    await userEvent.type(box(A), 'Half a');

    server.list = listOf([b]);
    await rebase();
    await vi.waitFor(() => expect(screen.queryByRole('listitem', { name: A })).toBeNull());
    server.list = listOf([a, b]);
    await rebase();

    await screen.findByRole('listitem', { name: A });
    expect(box(A).value).toBe('Half a');
  });

  it('warns before the page unloads while a reply box holds text, even out of view', async () => {
    await openSession({ reply: async () => Response.json({ ...listOf([a, b]), warning: null }) });
    expect(unloadBlocked()).toBe(false);

    await userEvent.type(box(A), 'Half a');
    expect(unloadBlocked()).toBe(true);

    await openDrafts();
    expect(unloadBlocked()).toBe(true);

    await openFollowUps();
    await userEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
    expect(unloadBlocked()).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
    await openFollowUps();
    await userEvent.click(button(A, 'Comment'));
    await vi.waitFor(() => expect(box(A).value).toBe(''));
    expect(unloadBlocked()).toBe(false);
  });

  it('keeps warning when a reply fails with its text kept', async () => {
    await openSession({
      reply: async () => Response.json({ error: 'Not allowed' }, { status: 502 }),
    });
    await userEvent.type(box(A), 'Done.');
    await userEvent.click(button(A, 'Comment'));

    expect((await on(A).findByRole('alert')).textContent).toContain('Not allowed');
    expect(box(A).value).toBe('Done.');
    expect(unloadBlocked()).toBe(true);
  });

  it('keeps warning for the text of a thread that left the list when another was resolved', async () => {
    await openSession();
    await userEvent.type(box(A), 'Half a');
    const stubbed = fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url === '/api/sessions/1/threads/PRRT_b/resolve'
        ? Response.json(listOf([b]))
        : stubbed(url, init),
    );

    await userEvent.click(button(B, 'Accept'));

    await vi.waitFor(() => expect(screen.queryByRole('listitem', { name: A })).toBeNull());
    expect(unloadBlocked()).toBe(true);
  });

  it('warns while a reply is being sent, and not once it has posted', async () => {
    const reply = Promise.withResolvers<Response>();
    await openSession({ reply: () => reply.promise });
    await userEvent.type(box(A), 'Done.');
    await userEvent.click(button(A, 'Comment'));
    expect(unloadBlocked()).toBe(true);

    await act(async () => reply.resolve(Response.json({ ...listOf([a, b]), warning: null })));
    await vi.waitFor(() => expect(box(A).value).toBe(''));
    expect(unloadBlocked()).toBe(false);
  });

  it('warns while a resolve is being sent from an empty box, and not once it is done', async () => {
    const resolve = Promise.withResolvers<Response>();
    await openSession({ resolve: () => resolve.promise });
    await userEvent.click(button(A, 'Accept'));
    expect(unloadBlocked()).toBe(true);

    await act(async () => resolve.resolve(Response.json(listOf([a, b]))));
    await vi.waitFor(() => expect(button(A, 'Accept').disabled).toBe(false));
    expect(unloadBlocked()).toBe(false);
  });

  it('warns while a Retry resolve is being sent, and not once it is done', async () => {
    const retry = Promise.withResolvers<Response>();
    let resolves = 0;
    await openSession({
      reply: async () => Response.json({ ...listOf([a, b]), warning: null }),
      resolve: async () =>
        resolves++ === 0 ? Response.json({ error: 'Not allowed' }, { status: 502 }) : retry.promise,
    });
    await userEvent.type(box(A), 'Done.');
    await userEvent.click(button(A, 'Accept'));
    await on(A).findByRole('button', { name: 'Retry resolve' });
    expect(unloadBlocked()).toBe(false);

    await userEvent.click(button(A, 'Retry resolve'));
    expect(unloadBlocked()).toBe(true);

    await act(async () => retry.resolve(Response.json(listOf([a, b]))));
    await vi.waitFor(() => expect(button(A, 'Accept').disabled).toBe(false));
    expect(unloadBlocked()).toBe(false);
  });
});
