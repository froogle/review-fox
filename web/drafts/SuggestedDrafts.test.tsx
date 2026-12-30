import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type Draft, parseApiJson } from '../api';
import { SessionView } from '../session/SessionView';
import type { Reveal } from '../sessionState/reviewFocus';
import { unloadBlocked } from '../testing/beforeUnload';
import { aChangedFile, aDraft, aRun, aSession } from '../testing/builders';
import { editBox, fixBox } from '../testing/draftEditor';
import { FakeEventSource } from '../testing/fakeEventSource';
import { callsTo, sentJson, sentPatches } from '../testing/fetchCalls';

// Monaco doesn't run in jsdom: the fake shows which file is open and the line it was asked to reveal.
vi.mock('../code/DiffEditor', () => ({
  DiffEditor: (p: { path: string; reveal: Reveal | null }) => (
    <div data-testid="diff-editor" data-path={p.path} data-reveal={p.reveal?.line ?? ''} />
  ),
  CodeEditor: (p: { path: string; reveal: Reveal | null }) => (
    <div data-testid="code-editor" data-path={p.path} data-reveal={p.reveal?.line ?? ''} />
  ),
}));

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}; // jsdom has none; the queue scrolls to the current draft
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  localStorage.clear(); // the panels remember being hidden
});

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

const files = [
  aChangedFile({
    path: 'auth.js',
    status: 'added',
    additions: 2,
    deletions: 0,
    hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 }],
  }),
];

// The first finding of `run`, as a suggestion.
const draft = (over: Partial<Draft>): Draft =>
  aDraft({
    findingId: 1,
    severity: 'blocker',
    file: 'auth.js',
    line: 2,
    endLine: 2,
    body: '**SQL injection**\n\nBind it.',
    ...over,
  });

const run = aRun({
  id: 5,
  status: 'done',
  verdict: 'blocker',
  finishedAt: '2026-11-28T12:01:00.000Z',
  inputTokens: 1000,
  outputTokens: 100,
  costUsd: 0.01,
  summary: 'One injectable query.',
  findings: [
    {
      id: 1,
      severity: 'blocker',
      file: 'auth.js',
      line: 2,
      endLine: null,
      title: 'SQL injection',
      body: 'Bind it.',
      suggestedFix: null,
    },
    {
      id: 2,
      severity: 'nit',
      file: 'README.md',
      line: 1,
      endLine: 3,
      title: 'Typo',
      body: 'teh',
      suggestedFix: null,
    },
  ],
  rulesUsed: [
    { name: 'CLAUDE.md', source: 'project' },
    { name: 'OWASP basics', source: 'default' },
  ],
  rulesSent: [{ name: 'CLAUDE.md', source: 'project' }],
});

const runDrafts = () => [
  draft({ id: 1 }),
  draft({
    id: 2,
    findingId: 2,
    severity: 'nit',
    file: 'README.md',
    line: 1,
    endLine: 3,
    body: '**Typo**\n\nteh',
    onDiff: false,
  }),
];

// In-memory drafts API. `drafts` can be swapped by a test (e.g. when a run finishes).
function stubApi(initial: Draft[]) {
  const api = { drafts: [...initial] };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/files') return Response.json(files);
    const [, encodedPath = ''] = url.split('=', 2);
    if (url.startsWith('/api/sessions/1/diff?path=')) {
      const path = decodeURIComponent(encodedPath);
      return Response.json({ path, oldPath: null, base: '', head: 'a\nb\n', binary: false });
    }
    if (url.startsWith('/api/sessions/1/file?path='))
      return Response.json({
        path: decodeURIComponent(encodedPath),
        content: 'a\nb\nc\n',
        binary: false,
      });
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(api.drafts);
    const m = /^\/api\/sessions\/1\/drafts\/(\d+)$/.exec(url);
    if (m && method === 'PATCH') {
      const d = api.drafts.find((x) => x.id === Number(m[1]));
      if (!d || typeof init?.body !== 'string') throw new Error(`unexpected PATCH ${url}`);
      Object.assign(d, parseApiJson<Partial<Draft>>(init.body));
      return Response.json(d);
    }
    if (url.endsWith('review-threads'))
      return Response.json({ threads: [], toAnswer: [], error: null });
    return Response.json([], { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, api };
}

const queue = () => screen.getByRole('list', { name: 'Draft queue' });
// The first of `items` whose text contains `text`.
function itemWith(items: HTMLElement[], text: string) {
  const item = items.find((li) => li.textContent.includes(text));
  if (!item) throw new Error(`no item containing "${text}"`);
  return item;
}
const draftItem = async (text: string) =>
  itemWith(
    await within(await screen.findByRole('region', { name: 'Drafts' })).findAllByRole('listitem'),
    text,
  );
const queueItem = async (text: string) =>
  itemWith(
    await within(await screen.findByRole('list', { name: 'Draft queue' })).findAllByRole(
      'listitem',
    ),
    text,
  );
const press = (item: HTMLElement, name: string) =>
  userEvent.click(within(item).getByRole('button', { name }));
async function saveEdit(item: HTMLElement, text: string) {
  await press(item, 'Edit');
  await userEvent.type(editBox(item), text);
  await press(item, 'Save');
}

describe('suggested drafts in the queue', () => {
  it('shares one SSE stream between the sidebar, the diagram and posting', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    expect(FakeEventSource.instances.map((es) => es.url)).toEqual(['/api/sessions/1/events']);
  });

  it('accepts and discards suggested drafts; only accepted ones will be posted', async () => {
    const { fetchMock } = stubApi(runDrafts());
    renderSession();

    const blocker = await queueItem('auth.js:2');
    expect(blocker.textContent).toContain('suggested');
    expect(blocker.textContent).toContain('Security');
    expect(screen.getByText('0 of 2 drafts will be posted')).toBeTruthy();

    await userEvent.click(within(blocker).getByRole('button', { name: 'Accept' }));
    await vi.waitFor(async () =>
      expect((await draftItem('auth.js:2')).textContent).toContain('accepted'),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ state: 'accepted' }),
      }),
    );

    const nit = await queueItem('README.md:1–3');
    await userEvent.click(within(nit).getByRole('button', { name: 'Discard' }));
    await vi.waitFor(async () =>
      expect((await draftItem('README.md:1–3')).textContent).toContain('discarded'),
    );
    expect(screen.getByText('1 of 2 drafts will be posted')).toBeTruthy();
    // Agent drafts are discarded (kept in the queue), not deleted.
    expect(within(queue()).queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('Save stores the edit and accepts the draft in one request; Undo keeps the text', async () => {
    const { fetchMock } = stubApi(runDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    expect(screen.getByText('0 of 2 drafts will be posted')).toBeTruthy();
    await press(blocker, 'Edit');
    await userEvent.clear(editBox(blocker));
    await userEvent.type(editBox(blocker), 'Use bind parameters.');
    await press(blocker, 'Save');

    const decided = await screen.findByRole('group', { name: 'Decided (1)' });
    const row = within(within(decided).getByRole('list', { name: 'Decided drafts' })).getByRole(
      'listitem',
    );
    expect(row.textContent).toContain('accepted');
    await press(row, 'Expand SQL injection');
    expect(row.textContent).toContain('Use bind parameters.');
    const patches = callsTo(fetchMock, /^\/api\/sessions\/1\/drafts\//, 'PATCH');
    expect(patches.map(([url]) => url)).toEqual(['/api/sessions/1/drafts/1']);
    expect(sentJson(patches[0])).toEqual({
      body: '**SQL injection**\n\nUse bind parameters.',
      state: 'accepted',
    });
    expect(screen.getByText('1 of 2 drafts will be posted')).toBeTruthy();

    await press(row, 'Undo');
    await vi.waitFor(async () =>
      expect((await queueItem('auth.js:2')).textContent).toContain('suggested'),
    );
    expect((await queueItem('auth.js:2')).textContent).toContain('Use bind parameters.');
    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/drafts/1', 'PATCH').at(-1))).toEqual({
      state: 'suggested',
    });
    expect(screen.getByText('0 of 2 drafts will be posted')).toBeTruthy();
  });

  it('Save on a stale suggestion accepts it, but it is still not counted and keeps its notice', async () => {
    stubApi([draft({ id: 1, stale: true })]);
    renderSession();
    const blocker = await queueItem('auth.js:2');
    expect(screen.getByText('0 of 1 drafts will be posted')).toBeTruthy();
    await saveEdit(blocker, '!');

    const row = await draftItem('auth.js:2');
    await vi.waitFor(() => expect(row.textContent).toContain('accepted'));
    expect(screen.getByText('0 of 1 drafts will be posted')).toBeTruthy();
    await press(row, 'Expand SQL injection');
    expect(within(row).getByRole('status').textContent).toContain('won’t be posted');
  });

  it('warns before the page unloads while a draft edit has changed text', async () => {
    stubApi(runDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    expect(unloadBlocked()).toBe(false);

    await press(blocker, 'Edit');
    expect(unloadBlocked()).toBe(false);

    await userEvent.type(editBox(blocker), 'x');
    expect(unloadBlocked()).toBe(true);

    await userEvent.type(editBox(blocker), '{Backspace}');
    expect(unloadBlocked()).toBe(false);

    await userEvent.type(editBox(blocker), 'y');
    await press(blocker, 'Cancel');
    await press(blocker, 'Throw away edits');
    expect(unloadBlocked()).toBe(false);

    await saveEdit(blocker, 'x');
    await screen.findByRole('group', { name: 'Decided (1)' });
    expect(unloadBlocked()).toBe(false);
  });

  it('warns before the page unloads while a fix edit has changed text (#25)', async () => {
    stubApi([draft({ id: 1, suggestedFix: 'old()' })]);
    renderSession();
    const blocker = await queueItem('auth.js:2');

    await press(blocker, 'Edit');
    await userEvent.type(fixBox(blocker), 'x');
    expect(unloadBlocked()).toBe(true);

    await userEvent.type(fixBox(blocker), '{Backspace}');
    expect(unloadBlocked()).toBe(false);

    await userEvent.type(fixBox(blocker), 'y');
    await press(blocker, 'Cancel');
    await press(blocker, 'Throw away edits');
    expect(unloadBlocked()).toBe(false);

    await press(blocker, 'Edit');
    await userEvent.type(fixBox(blocker), 'x');
    await press(blocker, 'Save');
    await screen.findByRole('group', { name: 'Decided (1)' });
    expect(unloadBlocked()).toBe(false);
  });

  it('does not warn for a fix typed and deleted again when the fix has CRLF line endings', async () => {
    stubApi([draft({ id: 1, suggestedFix: 'a\r\nb' })]);
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await press(blocker, 'Edit');
    expect(unloadBlocked()).toBe(false);
    await userEvent.type(fixBox(blocker), 'x{Backspace}');
    expect(unloadBlocked()).toBe(false);
  });

  it('keeps warning after a fix edit fails to save', async () => {
    const { fetchMock } = stubApi([draft({ id: 1, suggestedFix: 'old()' })]);
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await press(blocker, 'Edit');
    await userEvent.type(fixBox(blocker), 'x');
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'disk full' }, { status: 500 }));
    await press(blocker, 'Save');
    expect(await within(blocker).findByRole('alert')).toBeTruthy();
    expect(fixBox(blocker)).toHaveProperty('value', 'old()x');
    expect(unloadBlocked()).toBe(true);
  });

  it('warns while any of several draft edits has changed text', async () => {
    stubApi(runDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    const nit = await queueItem('README.md:1–3');
    await press(blocker, 'Edit');
    await press(nit, 'Edit');

    await userEvent.type(editBox(blocker), 'x');
    expect(unloadBlocked()).toBe(true);

    await press(blocker, 'Cancel');
    await press(blocker, 'Throw away edits');
    expect(unloadBlocked()).toBe(false);

    await userEvent.type(editBox(nit), 'x');
    expect(unloadBlocked()).toBe(true);
  });

  it('does not warn for a draft edit typed and deleted again when the body has CRLF line endings', async () => {
    stubApi([draft({ id: 1, body: 'a\r\nb' })]);
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await press(blocker, 'Edit');
    expect(unloadBlocked()).toBe(false);
    await userEvent.type(editBox(blocker), 'x{Backspace}');
    expect(unloadBlocked()).toBe(false);
  });

  it('keeps the edit, the decision and the focus, and keeps warning, after a save fails', async () => {
    const { fetchMock } = stubApi(runDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await userEvent.click(within(blocker).getByRole('heading'));
    await press(blocker, 'Edit');
    const box = editBox(blocker);
    await userEvent.type(box, 'x');
    for (const status of [500, 409]) {
      fetchMock.mockResolvedValueOnce(Response.json({ error: `failed ${status}` }, { status }));
      await press(blocker, 'Save');
      expect((await within(blocker).findByRole('alert')).textContent).toContain(String(status));
      expect(editBox(blocker)).toBe(box);
      expect(box).toHaveProperty('value', 'Bind it.x');
      expect(blocker.textContent).toContain('suggested');
      expect(blocker.getAttribute('aria-current')).toBe('true');
      expect(screen.getByText('0 of 2 drafts will be posted')).toBeTruthy();
      expect(unloadBlocked()).toBe(true);
    }
  });
});

describe('how a draft reads in the queue', () => {
  const items = () =>
    within(queue())
      .getAllByRole('listitem')
      .filter((li) => li.parentElement === queue());

  it('lists blockers first, then lower severities, then your own drafts', async () => {
    stubApi([
      draft({
        id: 3,
        origin: 'user',
        agentRunId: null,
        findingId: null,
        severity: null,
        state: 'accepted',
        file: 'a.js',
        line: 1,
        body: 'Mine',
      }),
      ...runDrafts(),
      draft({
        id: 4,
        findingId: 4,
        severity: 'major',
        file: 'b.js',
        body: '**Slow loop**\n\nN+1.',
      }),
    ]);
    renderSession();
    await queueItem('auth.js:2');
    expect(items().map((li) => li.querySelector('.badge')?.textContent)).toEqual([
      'blocker',
      'major',
      'nit',
      'yours',
    ]);
  });

  it('shows the severity, the title as a heading and the body as Markdown', async () => {
    stubApi([draft({ body: '**SQL injection**\n\nConcatenated `name`.\nUse **bind** params.' })]);
    renderSession();
    const item = await queueItem('auth.js:2');
    expect(item.className).toContain('sev-blocker');
    expect(within(item).getByRole('heading', { name: 'SQL injection' })).toBeTruthy();
    expect(item.textContent).not.toContain('**');
    expect(within(item).getByText('name').tagName).toBe('CODE');
    expect(within(item).getByText('bind').tagName).toBe('STRONG');
  });

  it.each([
    { name: 'an edited suggestion', over: { yours: true }, mark: ['suggested', 'edited'] },
    { name: 'an untouched suggestion', over: { yours: false }, mark: ['suggested'] },
    {
      name: 'an edited suggestion once posted',
      over: { yours: true, state: 'posted' as const },
      mark: ['posted'],
    },
  ])('marks $name in its card head: $mark', async ({ over, mark }) => {
    stubApi([draft({ origin: 'agent', ...over })]);
    renderSession();
    const head = (await screen.findByRole('heading', { name: 'SQL injection' })).closest(
      '.review-card-head',
    );
    expect(
      [...(head?.querySelectorAll('.badge') ?? [])].slice(1).map((b) => b.textContent),
    ).toEqual(mark);
  });

  it('shows the suggested fix as its own labelled, highlighted block', async () => {
    stubApi([draft({ suggestedFix: 'Bind it:\n\n```\nconst x = db.query(sql, [name]);\n```' })]);
    renderSession();
    const fix = within(await queueItem('auth.js:2')).getByRole('figure', { name: 'Suggested fix' });
    expect(fix.querySelector(':scope pre code')?.className).toContain('language-javascript');
    expect(fix.querySelector('.hljs-keyword')?.textContent).toBe('const');
  });

  it('shows a suggested fix that is bare code as a code block, indentation kept', async () => {
    const code = "const x = db.query(sql, {\n  params: [name],\n  mode: 'strict',\n});";
    stubApi([draft({ suggestedFix: code })]);
    renderSession();
    const fix = within(await queueItem('auth.js:2')).getByRole('figure', { name: 'Suggested fix' });
    const block = fix.querySelector(':scope pre code');
    expect(block?.className).toContain('language-javascript');
    expect(block?.textContent).toBe(`${code}\n`);
  });

  it('shows a suggested fix that is one fenced block as one code block in the file language', async () => {
    stubApi([draft({ suggestedFix: '```ts\nconst x = db.query(sql, [name]);\n```' })]);
    renderSession();
    const fix = within(await queueItem('auth.js:2')).getByRole('figure', { name: 'Suggested fix' });
    const blocks = fix.querySelectorAll(':scope pre code');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.className).toContain('language-javascript');
    expect(blocks[0]?.textContent).toBe('const x = db.query(sql, [name]);\n');
  });

  it('shows no suggested fix when the fix is an empty fenced block', async () => {
    stubApi([draft({ suggestedFix: '```\n```' })]);
    renderSession();
    expect(
      within(await queueItem('auth.js:2')).queryByRole('figure', { name: 'Suggested fix' }),
    ).toBeNull();
  });

  it('keeps a suggested fix written as prose as prose', async () => {
    stubApi([draft({ suggestedFix: 'Compute `stdio` once, then call `spawn` once.' })]);
    renderSession();
    const fix = within(await queueItem('auth.js:2')).getByRole('figure', { name: 'Suggested fix' });
    expect(fix.querySelector('pre')).toBeNull();
    expect(fix.querySelector('p')?.textContent).toBe('Compute stdio once, then call spawn once.');
  });

  it('opens Edit with the title and the body in their own boxes, the body growing to fit', async () => {
    stubApi([draft({})]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    expect(within(item).getByRole('textbox', { name: 'Draft title' })).toHaveProperty(
      'value',
      'SQL injection',
    );
    const box = within(item).getByRole('textbox', { name: 'Edit draft' });
    expect(box).toHaveProperty('value', 'Bind it.');
    expect(box.classList.contains('autogrow')).toBe(true);
  });

  it('saves the title and the body as one comment, the title in bold as before', async () => {
    const { fetchMock } = stubApi([draft({})]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    const title = within(item).getByRole('textbox', { name: 'Draft title' });
    await userEvent.clear(title);
    await userEvent.type(title, 'SQL built from input');
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), ' Now.');
    await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/drafts/1', 'PATCH')[0])).toEqual({
      body: '**SQL built from input**\n\nBind it. Now.',
      state: 'accepted',
    });
  });

  it('edits a draft with no title in one box', async () => {
    stubApi([draft({ body: 'Just a note.' })]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    expect(within(item).queryByRole('textbox', { name: 'Draft title' })).toBeNull();
    expect(within(item).getByRole('textbox', { name: 'Edit draft' })).toHaveProperty(
      'value',
      'Just a note.',
    );
  });

  it('disables Save while the body is blank, even with a title', async () => {
    stubApi([draft({})]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    const box = within(item).getByRole('textbox', { name: 'Edit draft' });
    const save = within(item).getByRole('button', { name: 'Save' });
    await userEvent.clear(box);
    expect(save).toHaveProperty('disabled', true);
    await userEvent.type(box, ' '.repeat(3));
    expect(save).toHaveProperty('disabled', true);
    await userEvent.type(box, 'x');
    expect(save).toHaveProperty('disabled', false);
  });

  it('closes an unchanged editor on Escape or Cancel at once', async () => {
    stubApi([draft({})]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), '{Escape}');
    expect(within(item).queryByRole('textbox', { name: 'Edit draft' })).toBeNull();
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    await userEvent.click(within(item).getByRole('button', { name: 'Cancel' }));
    expect(within(item).queryByRole('textbox', { name: 'Edit draft' })).toBeNull();
  });

  it('asks before Cancel or Escape throws away typed changes', async () => {
    const { fetchMock } = stubApi([draft({})]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    const box = within(item).getByRole('textbox', { name: 'Edit draft' });
    await userEvent.type(box, ' More.');

    await userEvent.click(within(item).getByRole('button', { name: 'Cancel' }));
    const ask = within(item).getByRole('group', { name: 'Throw away your edits?' });
    expect(ask.closest('.draft-editor')).not.toBeNull();
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(within(item).queryByRole('group', { name: 'Throw away your edits?' })).toBeNull();
    expect(box).toHaveProperty('value', 'Bind it. More.');

    await userEvent.type(box, '{Escape}');
    expect(within(item).queryByRole('button', { name: 'Discard changes' })).toBeNull();
    await userEvent.click(within(item).getByRole('button', { name: 'Throw away edits' }));
    expect(within(item).queryByRole('textbox', { name: 'Edit draft' })).toBeNull();
    expect(item.textContent).not.toContain('More.');
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringMatching(/drafts\/\d+$/),
      expect.objectContaining({ method: 'PATCH' }),
    );
  });

  it('keeps an edit in progress across a reload, and forgets it once saved', async () => {
    stubApi([draft({})]);
    const first = renderSession();
    let item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    const title = within(item).getByRole('textbox', { name: 'Draft title' });
    await userEvent.type(title, ' risk');
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), ' More.');
    first.unmount();

    const second = renderSession();
    item = await queueItem('auth.js:2');
    expect(within(item).getByRole('textbox', { name: 'Draft title' })).toHaveProperty(
      'value',
      'SQL injection risk',
    );
    expect(within(item).getByRole('textbox', { name: 'Edit draft' })).toHaveProperty(
      'value',
      'Bind it. More.',
    );
    await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit draft' })).toBeNull());
    second.unmount();

    renderSession();
    item = await draftItem('auth.js:2');
    await userEvent.click(within(item).getByRole('heading'));
    expect(within(item).queryByRole('textbox', { name: 'Edit draft' })).toBeNull();
  });

  it('tells you under the fix box to write only the replacement code (#96)', async () => {
    const hint = 'Only the code that replaces the flagged lines. Put advice in the comment.';
    stubApi([draft({ suggestedFix: 'old()' })]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await press(item, 'Edit');
    expect(
      within(item).getByRole('textbox', { name: 'Edit suggested fix', description: hint }),
    ).toBe(fixBox(item));
  });

  it('keeps a fix edit in progress across a reload, and saves it', async () => {
    const { fetchMock } = stubApi([draft({ suggestedFix: 'old()' })]);
    const first = renderSession();
    let item = await queueItem('auth.js:2');
    await press(item, 'Edit');
    await userEvent.type(fixBox(item), ' + 1');
    first.unmount();

    renderSession();
    item = await queueItem('auth.js:2');
    expect(fixBox(item)).toHaveProperty('value', 'old() + 1');
    expect(unloadBlocked()).toBe(true);
    await press(item, 'Save');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({
        body: JSON.stringify({
          body: '**SQL injection**\n\nBind it.',
          suggestedFix: 'old() + 1',
          state: 'accepted',
        }),
      }),
    );
  });

  it('restores an edit kept before fixes could be edited, leaving the fix as it was', async () => {
    const { fetchMock } = stubApi([draft({ suggestedFix: 'old()' })]);
    sessionStorage.setItem(
      'review-fox.draftEdit.1.1',
      JSON.stringify({ title: 'SQL injection', rest: 'Bind it. More.' }),
    );

    renderSession();
    const item = await queueItem('auth.js:2');
    expect(within(item).getByRole('textbox', { name: 'Edit draft' })).toHaveProperty(
      'value',
      'Bind it. More.',
    );
    expect(fixBox(item)).toHaveProperty('value', 'old()');
    await press(item, 'Save');
    await vi.waitFor(() =>
      expect(sentPatches(fetchMock, '/api/sessions/1/drafts/1')).toEqual([
        { body: '**SQL injection**\n\nBind it. More.', state: 'accepted' },
      ]),
    );
  });

  it('ignores a kept fix edit once the draft has no fix when the editor reopens', async () => {
    const { fetchMock, api } = stubApi([draft({ suggestedFix: 'old()' })]);
    const first = renderSession();
    let item = await queueItem('auth.js:2');
    await press(item, 'Edit');
    await userEvent.type(fixBox(item), ' + 1');
    first.unmount();
    api.drafts = [draft({ suggestedFix: null })];

    renderSession();
    item = await queueItem('auth.js:2');
    expect(within(item).queryByRole('textbox', { name: 'Edit suggested fix' })).toBeNull();
    expect(unloadBlocked()).toBe(false);
    await press(item, 'Save');
    await vi.waitFor(() =>
      expect(sentPatches(fetchMock, '/api/sessions/1/drafts/1')).toEqual([
        { body: '**SQL injection**\n\nBind it.', state: 'accepted' },
      ]),
    );
  });

  it('forgets an edit in progress once it is thrown away', async () => {
    stubApi([draft({})]);
    const first = renderSession();
    let item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), ' More.');
    await userEvent.click(within(item).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(item).getByRole('button', { name: 'Throw away edits' }));
    first.unmount();

    renderSession();
    item = await queueItem('auth.js:2');
    expect(within(item).queryByRole('textbox', { name: 'Edit draft' })).toBeNull();
  });

  it('opens the original text after a reloaded edit is thrown away', async () => {
    stubApi([draft({})]);
    const first = renderSession();
    let item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), ' More.');
    first.unmount();

    renderSession();
    item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(item).getByRole('button', { name: 'Throw away edits' }));
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    expect(within(item).getByRole('textbox', { name: 'Edit draft' })).toHaveProperty(
      'value',
      'Bind it.',
    );
    await userEvent.click(within(item).getByRole('button', { name: 'Cancel' }));
    expect(within(item).queryByRole('textbox', { name: 'Edit draft' })).toBeNull();
  });

  it('opens the saved text after a reloaded edit is saved', async () => {
    stubApi([draft({})]);
    const first = renderSession();
    let item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), ' More.');
    first.unmount();

    renderSession();
    item = await queueItem('auth.js:2');
    await userEvent.type(within(item).getByRole('textbox', { name: 'Edit draft' }), ' Again.');
    await userEvent.click(within(item).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit draft' })).toBeNull());
    item = await draftItem('auth.js:2');
    await userEvent.click(within(item).getByRole('heading'));
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    expect(within(item).getByRole('textbox', { name: 'Edit draft' })).toHaveProperty(
      'value',
      'Bind it. More. Again.',
    );
  });

  it('puts the cursor in the text box when Edit opens', async () => {
    stubApi([draft({})]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await userEvent.click(within(item).getByRole('button', { name: 'Edit' }));
    expect(document.activeElement).toBe(within(item).getByRole('textbox', { name: 'Edit draft' }));
  });

  it('collapses long bodies behind Show more', async () => {
    stubApi([draft({ body: `**Long**\n\n${'Many words here. '.repeat(80)}` })]);
    renderSession();
    const item = await queueItem('auth.js:2');
    const more = within(item).getByRole('button', { name: 'Show more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(more);
    expect(
      within(item).getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded'),
    ).toBe('true');
  });
});

const detail = () => screen.getByRole('region', { name: 'Security details' });

async function openDetail() {
  FakeEventSource.all.emit('runs', [run]);
  await userEvent.click(screen.getByRole('article', { name: 'Security' }));
  return detail();
}

describe('agent detail view', () => {
  it('shows the verdict, summary, findings grouped by severity and the rules sent and cited', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    const view = await openDetail();

    const verdict = within(view).getByText('Blocker found');
    expect(verdict.closest('p')?.classList).toContain('status-blocker');
    expect(view.textContent).toContain('One injectable query.');

    const groups = within(view)
      .getAllByRole('region')
      .map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual(['Blocker findings', 'Nit findings']);
    const blockers = within(view).getByRole('region', { name: 'Blocker findings' });
    expect(blockers.textContent).toContain('SQL injection');
    expect(blockers.textContent).toContain('auth.js:2');

    const sent = within(view).getByRole('list', { name: 'Rules sent' });
    expect(within(sent).getByRole('listitem').textContent).toBe('CLAUDE.md project cited');
    expect(within(view).getByRole('heading', { name: 'Also cited' })).toBeTruthy();
    const cited = within(view).getByRole('list', { name: 'Also cited' });
    expect(within(cited).getByRole('listitem').textContent).toBe('OWASP basics default');

    // Clicking the card again closes it.
    await userEvent.click(screen.getByRole('article', { name: 'Security' }));
    expect(screen.queryByRole('region', { name: 'Security details' })).toBeNull();
  });

  it('lists the rules the server sent, with scope, truncated/skipped and which the model cited', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    FakeEventSource.all.emit('runs', [
      {
        ...run,
        rulesSent: [
          {
            name: 'app/models/AGENTS.md',
            source: 'project',
            scope: 'app/models/',
            truncated: true,
          },
          { name: 'CLAUDE.md', source: 'project' },
          { name: 'app/AGENTS.md', source: 'project', scope: 'app/', skipped: true },
        ],
      },
    ]);
    await userEvent.click(screen.getByRole('article', { name: 'Security' }));
    const view = detail();
    const sent = within(view).getByRole('list', { name: 'Rules sent' });
    expect(
      within(sent)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'app/models/AGENTS.md project app/models/ truncated',
      'CLAUDE.md project cited',
      'app/AGENTS.md project app/ skipped',
    ]);
    // Cited rules the server didn't send (a general checklist) are listed on their own.
    const cited = within(view).getByRole('list', { name: 'Also cited' });
    expect(
      within(cited)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['OWASP basics default']);
  });

  it('says which of the rules sent went out as a title only', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    FakeEventSource.all.emit('runs', [
      {
        ...run,
        rulesSent: [
          { name: 'CLAUDE.md', source: 'project' },
          { name: 'docs/adr/0001-tokens.md', source: 'project', titleOnly: true },
        ],
      },
    ]);
    await userEvent.click(screen.getByRole('article', { name: 'Security' }));
    const sent = within(detail()).getByRole('list', { name: 'Rules sent' });
    expect(
      within(sent)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['CLAUDE.md project cited', 'docs/adr/0001-tokens.md project title only']);
  });

  it('saves an edit and discards from the detail view, in step with the queue', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    const view = await openDetail();
    const blockers = within(view).getByRole('region', { name: 'Blocker findings' });
    const nits = within(view).getByRole('region', { name: 'Nit findings' });

    await userEvent.click(within(blockers).getByRole('button', { name: 'Edit' }));
    const box = within(blockers).getByRole('textbox', { name: 'Edit draft' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Bind params.');
    await userEvent.click(within(blockers).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(blockers.textContent).toContain('accepted'));
    expect(unloadBlocked()).toBe(false);
    expect((await queueItem('README.md')).getAttribute('aria-current')).toBe('true');
    await userEvent.click(within(nits).getByRole('button', { name: 'Discard' }));

    expect(nits.textContent).toContain('discarded');
    expect((await draftItem('auth.js:2')).textContent).toContain('accepted');
    expect((await draftItem('README.md')).textContent).toContain('discarded');
    await userEvent.click(
      within(await draftItem('auth.js:2')).getByRole('button', { name: 'Expand SQL injection' }),
    );
    expect((await draftItem('auth.js:2')).textContent).toContain('Bind params.');
  });

  it('warns while a draft edit in the detail view has changed text', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    const blockers = within(await openDetail()).getByRole('region', { name: 'Blocker findings' });

    await press(blockers, 'Edit');
    await userEvent.type(editBox(blockers), 'x');
    expect(unloadBlocked()).toBe(true);

    await press(blockers, 'Cancel');
    await press(blockers, 'Throw away edits');
    expect(unloadBlocked()).toBe(false);
  });

  it('closes the queue editor of a draft the detail view saves, and stops warning', async () => {
    stubApi(runDrafts());
    renderSession();
    const queued = await queueItem('auth.js:2');
    const blockers = within(await openDetail()).getByRole('region', { name: 'Blocker findings' });
    await press(queued, 'Edit');
    await press(blockers, 'Edit');
    expect(unloadBlocked()).toBe(false);

    await userEvent.clear(editBox(blockers));
    await userEvent.type(editBox(blockers), 'Bind params.');
    await press(blockers, 'Save');

    await screen.findByRole('group', { name: 'Decided (1)' });
    expect(
      within(screen.getByRole('region', { name: 'Drafts' })).queryByRole('textbox', {
        name: 'Edit draft',
      }),
    ).toBeNull();
    expect(unloadBlocked()).toBe(false);
  });

  it('edits a draft’s fix from the detail view too (#25)', async () => {
    stubApi([draft({ id: 1, suggestedFix: 'old()' })]);
    renderSession();
    await queueItem('auth.js:2');
    const blockers = within(await openDetail()).getByRole('region', { name: 'Blocker findings' });

    await press(blockers, 'Edit');
    expect(editBox(blockers)).toHaveProperty('value', 'Bind it.');
    expect(fixBox(blockers)).toHaveProperty('value', 'old()');
  });

  it('sends no fix from a queue edit of the comment after the detail view saved a new fix', async () => {
    const { fetchMock } = stubApi([draft({ id: 1, suggestedFix: 'old()' })]);
    renderSession();
    await queueItem('auth.js:2');
    const blockers = within(await openDetail()).getByRole('region', { name: 'Blocker findings' });
    await press(blockers, 'Edit');

    await userEvent.clear(fixBox(blockers));
    await userEvent.type(fixBox(blockers), 'new()');
    await press(blockers, 'Save');
    await screen.findByRole('group', { name: 'Decided (1)' });
    const row = await draftItem('auth.js:2');
    await press(row, 'Expand SQL injection');
    await saveEdit(row, ' Now.');

    await vi.waitFor(() =>
      expect(sentPatches(fetchMock, '/api/sessions/1/drafts/1')).toEqual([
        { body: '**SQL injection**\n\nBind it.', suggestedFix: 'new()', state: 'accepted' },
        { body: '**SQL injection**\n\nBind it. Now.', state: 'accepted' },
      ]),
    );
  });

  it('reloads the drafts when a run finishes', async () => {
    const { api } = stubApi([]);
    renderSession();
    const es = FakeEventSource.all;
    es.emit('runs', [{ ...run, status: 'working', verdict: null, findings: [], rulesUsed: [] }]);
    api.drafts = runDrafts();
    es.emit('run', run);
    await queueItem('auth.js:2');
    expect(within(queue()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('reloads the drafts when a run finished while the browser had ended the stream', async () => {
    const { api } = stubApi([]);
    renderSession();
    FakeEventSource.at(0).emit('runs', [
      { ...run, status: 'working', verdict: null, findings: [], rulesUsed: [] },
    ]);
    FakeEventSource.at(0).abortByBrowser();
    api.drafts = runDrafts();

    const reopened = await waitFor(() => FakeEventSource.at(1), { timeout: 2000 });
    reopened.emit('runs', [run]);

    await queueItem('auth.js:2');
    expect(within(queue()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('reloads the drafts when a run finishes while the agents rail is hidden', async () => {
    const { api } = stubApi([]);
    renderSession();
    await userEvent.click(screen.getByRole('button', { name: 'Agents and files' }));
    expect(screen.queryByRole('complementary', { name: 'Agents' })).toBeNull();
    const es = FakeEventSource.all;
    es.emit('runs', [{ ...run, status: 'working', verdict: null, findings: [], rulesUsed: [] }]);
    api.drafts = runDrafts();
    es.emit('run', run);
    await queueItem('auth.js:2');
    expect(within(queue()).getAllByRole('listitem')).toHaveLength(2);
  });
});

describe('jump to code', () => {
  it('opens the finding’s file at its line from the detail view and the queue', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    const view = await openDetail();

    await userEvent.click(
      within(within(view).getByRole('region', { name: 'Blocker findings' })).getByRole('button', {
        name: 'Go to auth.js:2',
      }),
    );
    const editor = await screen.findByTestId('diff-editor');
    expect(editor.dataset['path']).toBe('auth.js');
    expect(editor.dataset['reveal']).toBe('2');
    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));

    // README.md isn't in the PR: it opens read-only at the PR head, at the draft's line.
    const nit = await queueItem('README.md');
    await userEvent.click(within(nit).getByRole('button', { name: 'Go to README.md:1–3' }));
    const readOnly = await screen.findByTestId('code-editor');
    expect(readOnly.dataset['path']).toBe('README.md');
    expect(readOnly.dataset['reveal']).toBe('1');
  });
});

describe('a suppressed finding in the detail view (#22)', () => {
  it('rolls up marked suppressed and, opened, offers only Restore', async () => {
    const { fetchMock } = stubApi([
      draft({ state: 'suppressed', duplicateOfThreadId: '11' }),
      ...runDrafts().slice(1),
    ]);
    renderSession();
    const view = await openDetail();
    const card = (await within(view).findByText('SQL injection')).closest<HTMLElement>('article');
    if (!card) throw new Error('no finding card');
    await vi.waitFor(() => expect(card.textContent).toContain('suppressed'));
    expect(card.textContent).not.toContain('Bind it.');

    await userEvent.click(within(card).getByRole('button', { name: 'Expand SQL injection' }));
    expect(
      within(card).queryAllByRole('button', { name: /^(Accept|Discard|Edit|Undo|Delete)$/ }),
    ).toEqual([]);
    await userEvent.click(within(card).getByRole('button', { name: 'Restore' }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ state: 'suggested' }) }),
    );
  });

  it('offers no Restore on a finding dismissed before (#72)', async () => {
    stubApi([
      draft({ state: 'suppressed', duplicateOfDraftId: 9, dismissedBefore: true }),
      ...runDrafts().slice(1),
    ]);
    renderSession();
    const view = await openDetail();
    const card = (await within(view).findByText('SQL injection')).closest<HTMLElement>('article');
    if (!card) throw new Error('no finding card');
    await userEvent.click(within(card).getByRole('button', { name: 'Expand SQL injection' }));
    expect(card.textContent).toContain('Dismissed before');
    expect(within(card).queryAllByRole('button', { name: /^(Restore|Undo|Delete)$/ })).toEqual([]);
  });
});

describe('rolling up decided drafts', () => {
  const decided = () => screen.getByRole<HTMLDetailsElement>('group', { name: /^Decided/ });
  const rowOf = (el: HTMLElement, text: string) =>
    itemWith(within(el).getAllByRole('listitem'), text);

  it('collapses an accepted draft to one line in a folded Decided group; the row opens again', async () => {
    stubApi(runDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await userEvent.click(within(blocker).getByRole('button', { name: 'Accept' }));

    await vi.waitFor(() => expect(decided().textContent).toContain('Decided (1)'));
    expect(decided().open).toBe(false);
    const row = rowOf(decided(), 'auth.js:2');
    expect(row.textContent).toContain('blocker');
    expect(row.textContent).toContain('SQL injection');
    expect(row.textContent).toContain('accepted');
    expect(row.textContent).not.toContain('Bind it.');
    expect(within(row).queryByRole('button', { name: 'Edit' })).toBeNull();

    expect(
      within(row)
        .getByRole('button', { name: 'Expand SQL injection' })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    const title = row.querySelector('.review-card-title');
    if (!title) throw new Error('the row has no title');
    await userEvent.click(title);
    expect(row.textContent).toContain('Bind it.');
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(
      within(row)
        .getByRole('button', { name: 'Collapse SQL injection' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('Undo puts a decided suggestion back in the queue, undecided', async () => {
    const { fetchMock } = stubApi([draft({ state: 'discarded' })]);
    renderSession();
    await userEvent.click(
      within(await draftItem('auth.js:2')).getByRole('button', { name: 'Expand SQL injection' }),
    );
    await userEvent.click(
      within(await draftItem('auth.js:2')).getByRole('button', { name: 'Undo' }),
    );
    await vi.waitFor(async () =>
      expect((await queueItem('auth.js:2')).textContent).toContain('suggested'),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ state: 'suggested' }),
      }),
    );
    expect(screen.queryByRole('group', { name: /^Decided/ })).toBeNull();
  });

  it('moves on to the next undecided suggestion in the list, until none are left', async () => {
    stubApi([
      ...runDrafts(),
      draft({
        id: 3,
        findingId: 3,
        severity: 'major',
        file: 'auth.js',
        line: 1,
        body: '**Slow**\n\nN+1.',
      }),
    ]);
    renderSession();

    await userEvent.click(
      within(await queueItem('auth.js:2')).getByRole('button', { name: 'Accept' }),
    );
    // Next in queue order: the major on auth.js:1.
    await vi.waitFor(async () =>
      expect((await queueItem('auth.js:1')).getAttribute('aria-current')).toBe('true'),
    );
    expect(document.activeElement).toBe(await queueItem('auth.js:1'));

    await userEvent.click(
      within(await queueItem('auth.js:1')).getByRole('button', { name: 'Discard' }),
    );
    await vi.waitFor(async () =>
      expect((await queueItem('README.md')).getAttribute('aria-current')).toBe('true'),
    );

    await userEvent.click(
      within(await queueItem('README.md')).getByRole('button', { name: 'Discard' }),
    );
    expect(await screen.findByText('All suggestions reviewed')).toBeTruthy();
  });

  it('Save moves on to the next undecided suggestion, as Accept does', async () => {
    stubApi(runDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await userEvent.click(within(blocker).getByRole('heading'));
    await saveEdit(blocker, 'x');

    await vi.waitFor(async () =>
      expect((await queueItem('README.md')).getAttribute('aria-current')).toBe('true'),
    );
    expect(document.activeElement).toBe(await queueItem('README.md'));
  });

  it('Save on a suggestion that is not current moves on as Accept would', async () => {
    const { fetchMock } = stubApi([
      ...runDrafts(),
      draft({ id: 3, findingId: 3, severity: 'major', line: 1, body: '**Slow**\n\nN+1.' }),
    ]);
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await userEvent.click(within(blocker).getByRole('heading'));
    const nit = await queueItem('README.md');
    await saveEdit(nit, '!');

    await vi.waitFor(() => expect(decided().textContent).toContain('Decided (1)'));
    expect(blocker.getAttribute('aria-current')).toBe('true');
    expect(document.activeElement).toBe(blocker);
    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/drafts/2', 'PATCH')[0])).toEqual({
      body: '**Typo**\n\nteh!',
      state: 'accepted',
    });
  });

  it('Save on a decided suggestion accepts it, discarded or accepted, and leaves the current one', async () => {
    const { fetchMock } = stubApi([
      draft({ id: 1, state: 'discarded' }),
      draft({ id: 2, findingId: 2, line: 1, state: 'accepted', body: '**Typo**\n\nteh' }),
    ]);
    renderSession();
    await screen.findByRole('group', { name: 'Decided (2)' });
    expect(screen.getByText('1 of 2 drafts will be posted')).toBeTruthy();

    for (const [id, title, body] of [
      [1, 'SQL injection', '**SQL injection**\n\nBind it.!'],
      [2, 'Typo', '**Typo**\n\nteh!'],
    ] as const) {
      const row = rowOf(decided(), title);
      await userEvent.click(within(row).getByRole('heading'));
      await saveEdit(row, '!');
      await vi.waitFor(() => expect(row.textContent).toContain('accepted'));
      expect(row.getAttribute('aria-current')).toBe('true');
      expect(screen.getByText('2 of 2 drafts will be posted')).toBeTruthy();
      expect(sentJson(callsTo(fetchMock, `/api/sessions/1/drafts/${id}`, 'PATCH')[0])).toEqual({
        body,
        state: 'accepted',
      });
    }
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('moves on without opening code when none is open', async () => {
    stubApi(runDrafts());
    renderSession();
    await userEvent.click(
      within(await queueItem('auth.js:2')).getByRole('button', { name: 'Accept' }),
    );
    await vi.waitFor(async () =>
      expect((await queueItem('README.md')).getAttribute('aria-current')).toBe('true'),
    );
    expect(screen.queryByTestId('diff-editor')).toBeNull();
    expect(screen.queryByTestId('code-editor')).toBeNull();
  });

  it('rolls up decided findings in the agent detail view too', async () => {
    stubApi(runDrafts());
    renderSession();
    await queueItem('auth.js:2');
    const view = await openDetail();
    const blockers = within(view).getByRole('region', { name: 'Blocker findings' });
    await userEvent.click(within(blockers).getByRole('button', { name: 'Accept' }));

    await vi.waitFor(() => expect(blockers.textContent).toContain('accepted'));
    expect(blockers.textContent).toContain('SQL injection');
    expect(blockers.textContent).not.toContain('Bind it.');
    expect(within(blockers).queryByRole('button', { name: 'Edit' })).toBeNull();
    await userEvent.click(within(blockers).getByRole('button', { name: 'Expand SQL injection' }));
    expect(blockers.textContent).toContain('Bind it.');
    expect(within(blockers).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });
});

describe('keyboard in the drafts panel (#41)', () => {
  const threeDrafts = () => [
    ...runDrafts(),
    draft({
      id: 3,
      origin: 'user',
      agentRunId: null,
      findingId: null,
      severity: null,
      state: 'accepted',
      file: 'a.js',
      line: 1,
      body: 'Mine',
    }),
  ];
  const current = () =>
    within(queue())
      .getAllByRole('listitem')
      .find((li) => li.getAttribute('aria-current') === 'true');

  it('j / k step through the drafts, focusing each', async () => {
    stubApi(threeDrafts());
    renderSession();
    await userEvent.click(within(await queueItem('auth.js:2')).getByRole('heading'));

    await userEvent.keyboard('j');
    expect(current()?.textContent).toContain('README.md');
    expect(document.activeElement).toBe(current());
    await userEvent.keyboard('j');
    expect(current()?.textContent).toContain('Mine');
    await userEvent.keyboard('j'); // stays on the last
    expect(current()?.textContent).toContain('Mine');
    await userEvent.keyboard('k');
    expect(current()?.textContent).toContain('README.md');
  });

  it('a accepts and d discards the current draft, moving on each time', async () => {
    const { fetchMock } = stubApi(threeDrafts());
    renderSession();
    await userEvent.click(within(await queueItem('auth.js:2')).getByRole('heading'));

    await userEvent.keyboard('a');
    await vi.waitFor(() => expect(current()?.textContent).toContain('README.md'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({ body: JSON.stringify({ state: 'accepted' }) }),
    );
    await userEvent.keyboard('d');
    expect(await screen.findByText('All suggestions reviewed')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/2',
      expect.objectContaining({ body: JSON.stringify({ state: 'discarded' }) }),
    );
  });

  it('does nothing while typing, or when the drafts panel doesn’t have focus', async () => {
    const { fetchMock } = stubApi(threeDrafts());
    renderSession();
    const blocker = await queueItem('auth.js:2');
    await userEvent.click(within(blocker).getByRole('heading'));
    await userEvent.click(within(blocker).getByRole('button', { name: 'Edit' }));
    await userEvent.type(within(blocker).getByRole('textbox', { name: 'Edit draft' }), 'adjk');
    expect(current()?.textContent).toContain('auth.js:2');
    await userEvent.click(within(blocker).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(blocker).getByRole('button', { name: 'Throw away edits' }));

    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement)) throw new TypeError('nothing is focused');
    focused.blur();
    await userEvent.keyboard('jad');
    expect(current()?.textContent).toContain('auth.js:2');
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringMatching(/drafts\/\d+$/),
      expect.objectContaining({ method: 'PATCH' }),
    );
  });
});

const backToDrafts = async () => {
  await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
  await screen.findByRole('list', { name: 'Draft queue' });
};

describe('code links in the list open the full-screen code view (#78)', () => {
  it('the file:line chip opens the code view at its line; back in the list, another opens its own', async () => {
    stubApi(runDrafts());
    renderSession();
    const chip = () => within(queue()).getByRole('button', { name: 'Go to auth.js:2' });
    await queueItem('auth.js:2');
    expect(chip().getAttribute('aria-expanded')).toBe('false');
    expect(chip().title).toBe('Open in code view');

    await userEvent.click(chip());
    expect((await screen.findByTestId('diff-editor')).dataset['reveal']).toBe('2');
    expect(screen.getByRole('button', { name: 'Code view' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    await backToDrafts();
    expect(screen.queryByTestId('diff-editor')).toBeNull();
    await userEvent.click(within(queue()).getByRole('button', { name: 'Go to README.md:1–3' }));
    expect((await screen.findByTestId('code-editor')).dataset['path']).toBe('README.md');
  });

  it('a path:line link in a body does the same', async () => {
    stubApi([draft({ body: '**SQL injection**\n\nSee `auth.js:1`.' })]);
    renderSession();
    await queueItem('auth.js:2');

    await userEvent.click(within(queue()).getByRole('button', { name: 'auth.js:1' }));
    expect((await screen.findByTestId('diff-editor')).dataset['reveal']).toBe('1');
    expect(screen.getByRole('main').className).toContain('full');
  });

  it.each(['{Enter}', ' '])(
    'a path:line link works from the keyboard with "%s", without leaving the page',
    async (key) => {
      stubApi([draft({ body: '**SQL injection**\n\nSee `auth.js:1`.' })]);
      renderSession();
      const card = await queueItem('auth.js:2');
      const link = within(card).getByRole('button', { name: 'auth.js:1' });
      expect(link.title).toBe('Open in code view');
      const url = location.href;

      within(card).getByRole('button', { name: 'Go to auth.js:2' }).focus();
      await userEvent.tab();
      expect(document.activeElement).toBe(link);
      await userEvent.keyboard(key);
      expect((await screen.findByTestId('diff-editor')).dataset['reveal']).toBe('1');
      expect(location.href).toBe(url);
    },
  );

  it('holding Space on a path:line link uses it once', async () => {
    const user = userEvent.setup(); // remembers the key held between the calls
    stubApi([draft({ body: '**SQL injection**\n\nSee `auth.js:1`.' })]);
    renderSession();
    const card = await queueItem('auth.js:2');

    within(card).getByRole('button', { name: 'auth.js:1' }).focus();
    await user.keyboard('[Space>2]');
    expect(screen.queryByTestId('diff-editor')).toBeNull();
    await user.keyboard('[/Space]');
    expect(await screen.findByTestId('diff-editor')).toBeTruthy();
    await backToDrafts();
    expect(screen.queryByTestId('diff-editor')).toBeNull();
  });

  it('using a path:line link does not select its draft', async () => {
    stubApi([draft({ body: '**SQL injection**\n\nSee `auth.js:1`.' })]);
    renderSession();
    const card = await queueItem('auth.js:2');

    await userEvent.click(within(card).getByRole('button', { name: 'auth.js:1' }));
    expect(await screen.findByTestId('diff-editor')).toBeTruthy();
    expect(card.getAttribute('aria-current')).toBeNull();
  });

  it('using a path:line link leaves an opened decided draft as it is', async () => {
    stubApi([draft({ state: 'accepted', body: '**SQL injection**\n\nSee `auth.js:1`.' })]);
    renderSession();
    const card = await draftItem('SQL injection');
    await userEvent.click(within(card).getByRole('button', { name: 'Expand SQL injection' }));

    await userEvent.click(within(card).getByRole('button', { name: 'auth.js:1' }));
    expect(await screen.findByTestId('diff-editor')).toBeTruthy();
    await backToDrafts();
    expect(card.getAttribute('aria-current')).toBeNull();
    expect(within(card).getByRole('button', { name: 'Collapse SQL injection' })).toBeTruthy();
  });
});

describe('a draft edit lost because its draft went (#169)', () => {
  const lostNotices = () =>
    screen.queryAllByRole('status').filter((n) => n.textContent.includes('was lost'));
  const lostNotice = async (title: string) => {
    const text = `Your unsaved edit to “${title}” was lost: the draft was removed.`;
    await waitFor(() => expect(lostNotices().some((n) => n.textContent.includes(text))).toBe(true));
    return itemWith(lostNotices(), text);
  };
  async function typeEdit(text: string, more: string) {
    const item = await queueItem(text);
    await press(item, 'Edit');
    await userEvent.type(editBox(item), more);
  }
  function rerun(api: { drafts: Draft[] }, drafts: Draft[]) {
    const es = FakeEventSource.all;
    es.emit('runs', [{ ...run, status: 'working', verdict: null, findings: [], rulesUsed: [] }]);
    api.drafts = drafts;
    es.emit('run', run);
  }
  const nitOnly = () => runDrafts().filter((d) => d.id === 2);
  const showView = (name: RegExp) =>
    userEvent.click(
      within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name }),
    );

  it('shows the lost edit’s text to copy when a re-run drops its draft, until dismissed', async () => {
    const { api } = stubApi(runDrafts());
    renderSession();
    await typeEdit('auth.js:2', ' Kept words.');
    expect(unloadBlocked()).toBe(true);

    rerun(api, nitOnly());
    const notice = await lostNotice('SQL injection');
    expect(unloadBlocked()).toBe(false);
    const box = within(notice).getByRole<HTMLTextAreaElement>('textbox');
    expect(box.value).toContain('Bind it. Kept words.');
    expect(box.readOnly).toBe(true);
    await press(notice, 'Dismiss');
    expect(lostNotices()).toHaveLength(0);
    expect(unloadBlocked()).toBe(false);
  });

  it('shows the notice back on Drafts when the draft went while the Diagram was showing', async () => {
    const { api } = stubApi(runDrafts());
    renderSession();
    await typeEdit('auth.js:2', ' Kept words.');
    await showView(/^Diagram/);

    rerun(api, nitOnly());
    await screen.findByRole('button', { name: /^Drafts 0\/1/ });
    await showView(/^Drafts/);

    const notice = await lostNotice('SQL injection');
    expect(within(notice).getByRole<HTMLTextAreaElement>('textbox').value).toContain('Kept words.');
  });

  it('keeps an undismissed notice across Drafts → Diagram → Drafts', async () => {
    const { api } = stubApi(runDrafts());
    renderSession();
    await typeEdit('auth.js:2', ' Kept words.');
    rerun(api, nitOnly());
    await lostNotice('SQL injection');

    await showView(/^Diagram/);
    expect(lostNotices()).toHaveLength(0);
    await showView(/^Drafts/);

    await lostNotice('SQL injection');
  });

  it('shows no notice when the edited draft is posted', async () => {
    const { api } = stubApi(runDrafts());
    renderSession();
    await typeEdit('auth.js:2', ' Kept words.');

    rerun(
      api,
      runDrafts().map((d) => (d.id === 1 ? { ...d, state: 'posted' } : d)),
    );

    await waitFor(() => expect(unloadBlocked()).toBe(false));
    expect(lostNotices()).toHaveLength(0);
  });

  it('shows one notice per lost edit', async () => {
    const { api } = stubApi(runDrafts());
    renderSession();
    await typeEdit('auth.js:2', ' Kept words.');
    await typeEdit('README.md:1–3', ' Also kept.');

    rerun(api, []);

    expect(
      within(await lostNotice('SQL injection')).getByRole<HTMLTextAreaElement>('textbox').value,
    ).toContain('Kept words.');
    expect(
      within(await lostNotice('Typo')).getByRole<HTMLTextAreaElement>('textbox').value,
    ).toContain('Also kept.');
    expect(lostNotices()).toHaveLength(2);
  });

  it('shows an edited suggested fix in its own read-only box', async () => {
    const { api } = stubApi([draft({ id: 1, suggestedFix: 'old()' })]);
    renderSession();
    const item = await queueItem('auth.js:2');
    await press(item, 'Edit');
    await userEvent.type(fixBox(item), 'x');

    rerun(api, []);

    const notice = await lostNotice('SQL injection');
    const fix = within(notice).getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Lost suggested fix',
    });
    expect(fix.value).toBe('old()x');
    expect(fix.readOnly).toBe(true);
  });

  it('says the draft was set aside when a re-run marks it a repeat', async () => {
    const { api } = stubApi(runDrafts());
    renderSession();
    await typeEdit('auth.js:2', ' Kept words.');

    rerun(
      api,
      runDrafts().map((d) =>
        d.id === 1 ? { ...d, state: 'suppressed', duplicateOfThreadId: '11' } : d,
      ),
    );

    const text =
      'Your unsaved edit to “SQL injection” was lost: the draft was set aside as a repeat.';
    await waitFor(() =>
      expect(lostNotices().map((n) => n.textContent)).toEqual([expect.stringContaining(text)]),
    );
    expect(
      within(lostNotices()[0] ?? document.body).getByRole<HTMLTextAreaElement>('textbox', {
        name: 'Lost edit',
      }).value,
    ).toContain('Kept words.');
  });
});
