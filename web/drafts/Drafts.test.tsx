import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type Draft, type LineRange, parseApiJson } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aSession } from '../testing/builders';
import { editBox, fixBox } from '../testing/draftEditor';
import { callsTo, sentJson, sentPatches } from '../testing/fetchCalls';

// Monaco doesn't run in jsdom. The fake lets a test "select" lines and shows the decorations it was given.
vi.mock('../code/DiffEditor', () => ({
  DiffEditor: (p: { path: string; drafts?: Draft[]; onSelectLines?: (r: LineRange) => void }) => (
    <div data-testid="diff-editor" data-path={p.path}>
      <button onClick={() => p.onSelectLines?.({ line: 3, endLine: 5 })}>
        select head lines 3-5
      </button>
      <button onClick={() => p.onSelectLines?.({ line: 9, endLine: 9 })}>click head line 9</button>
      <ul aria-label="Decorations">
        {p.drafts?.map((d) => (
          <li key={d.id}>{`${d.line}-${d.endLine} ${d.onDiff ? 'on' : 'off'}`}</li>
        ))}
      </ul>
    </div>
  ),
}));

const session = aSession();
const renderSession = (s = session) =>
  render(
    <SessionView
      session={s}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

const files = [
  aChangedFile({
    additions: 5,
    deletions: 2,
    hunks: [{ oldStart: 1, oldLines: 5, newStart: 1, newLines: 6 }],
  }),
  aChangedFile({ path: 'other.ts', deletions: 0 }),
];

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

// The JSON body the UI sent.
function sentBody(init?: RequestInit): string {
  if (typeof init?.body !== 'string') throw new TypeError('expected a JSON request body');
  return init.body;
}

function stubApi(initial: Draft[] = []) {
  let drafts = [...initial];
  let nextId = 100;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/files') return Response.json(files);
    if (url.startsWith('/api/sessions/1/diff?path=')) {
      const [, encoded = ''] = url.split('=', 2);
      const path = decodeURIComponent(encoded);
      return Response.json({ path, oldPath: null, base: 'a\n', head: 'b\n', binary: false });
    }
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/drafts' && method === 'GET') return Response.json(drafts);
    if (url === '/api/sessions/1/consolidated-preview' && method === 'POST') {
      const comments = drafts
        .filter((d) => d.state === 'accepted')
        .map((d) => ({
          path: d.file,
          line: d.line,
          endLine: d.endLine,
          body: d.body,
          draftIds: [d.id],
        }));
      return Response.json({
        comments,
        body: '',
        outsideDiff: '',
        summaryDraftIds: [],
        followUps: [],
        ownPr: false,
        leftOut: { undecided: 0, stale: 0 },
      });
    }
    if (url === '/api/sessions/1/posted-reviews' && method === 'GET') return Response.json([]);
    if (url === '/api/sessions/1/posted-reviews' && method === 'POST') {
      const sent = parseApiJson<{ comments: { draftIds: number[] }[] }>(sentBody(init));
      const ids = new Set(sent.comments.flatMap((c) => c.draftIds));
      drafts = drafts.map((d) => (ids.has(d.id) ? { ...d, state: 'posted' } : d));
      return Response.json({
        id: 1,
        sessionId: 1,
        githubReviewId: '9',
        event: 'COMMENT',
        url: 'https://github.com/x',
        postedAt: '',
      });
    }
    if (url === '/api/sessions/1/drafts' && method === 'POST') {
      const b = parseApiJson<Pick<Draft, 'file' | 'line' | 'endLine' | 'body'>>(sentBody(init));
      const d = draft({ id: nextId++, ...b, onDiff: b.endLine <= 6 });
      drafts.push(d);
      return Response.json(d);
    }
    const m = /^\/api\/sessions\/1\/drafts\/(\d+)$/.exec(url);
    if (m && method === 'PATCH') {
      const d = drafts.find((x) => x.id === Number(m[1]));
      if (!d) throw new Error(`no draft ${url}`);
      Object.assign(d, parseApiJson<Partial<Draft>>(sentBody(init)));
      return Response.json(d);
    }
    if (m && method === 'DELETE') {
      drafts = drafts.filter((x) => x.id !== Number(m[1]));
      return new Response(null, { status: 204 });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function openFile(name: RegExp) {
  const list = await screen.findByRole('list', { name: 'Changed files' });
  await userEvent.click(within(list).getByRole('button', { name }));
  return screen.findByTestId('diff-editor');
}

const queue = () => screen.getByRole('list', { name: 'Draft queue' });

describe('draft comments', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('grows the new draft box with its text', async () => {
    stubApi();
    renderSession();
    await openFile(/src\/app\.ts/);
    await userEvent.click(screen.getByRole('button', { name: 'select head lines 3-5' }));
    const box = screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–5' });
    expect(box.classList.contains('autogrow')).toBe(true);
  });

  it('adds a comment on a selected range as an accepted draft and lists it in the queue', async () => {
    const fetchMock = stubApi();
    renderSession();
    await openFile(/src\/app\.ts/);

    await userEvent.click(screen.getByRole('button', { name: 'select head lines 3-5' }));
    const box = screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–5' });
    expect(screen.getByText('New draft on src/app.ts:3–5')).toBeTruthy();
    expect(box.hasAttribute('aria-label')).toBe(false);
    const form = box.closest('form');
    if (!form) throw new Error('the comment box is not in a form');
    expect(
      within(form)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Add draft']);
    const note = screen.getByText('Nothing goes to GitHub until you post the review.');
    expect(note.closest('label')).toBeNull();
    await userEvent.type(box, 'Extract this');
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ file: 'src/app.ts', line: 3, endLine: 5, body: 'Extract this' }),
      }),
    );
    expect(screen.queryByRole('textbox', { name: /^New draft on/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    const item = await within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole(
      'listitem',
    );
    expect(item.textContent).toContain('src/app.ts:3–5');
    expect(item.textContent).toContain('accepted');
    expect(within(item).getByText('on-diff').title).toBe('Posts as a comment on the changed lines');
    expect(item.textContent).toContain('Extract this');
    expect(screen.getByText('1 of 1 drafts will be posted')).toBeTruthy();
  });

  it('keeps the typed text and follows a new selection in the comment box label', async () => {
    const fetchMock = stubApi();
    renderSession();
    await openFile(/src\/app\.ts/);

    await userEvent.click(screen.getByRole('button', { name: 'select head lines 3-5' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–5' }),
      'keep me',
    );
    await userEvent.click(screen.getByRole('button', { name: 'click head line 9' }));

    const box = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'New draft on src/app.ts:9',
    });
    expect(box.value).toBe('keep me');
    expect(screen.queryByRole('textbox', { name: /3–5/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ file: 'src/app.ts', line: 9, endLine: 9, body: 'keep me' }),
      }),
    );
  });

  it('keeps Add draft disabled until the box has more than whitespace', async () => {
    const fetchMock = stubApi();
    renderSession();
    await openFile(/src\/app\.ts/);
    await userEvent.click(screen.getByRole('button', { name: 'select head lines 3-5' }));
    const box = screen.getByRole('textbox', { name: /^New draft on/ });
    const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add draft' });
    expect(add.disabled).toBe(true);

    await userEvent.type(box, ' '.repeat(3));
    await userEvent.click(add);
    expect(add.disabled).toBe(true);
    expect(callsTo(fetchMock, '/api/sessions/1/drafts')).toEqual([]);

    await userEvent.type(box, 'x');
    expect(add.disabled).toBe(false);
  });

  it('says so when the drafts cannot be loaded', async () => {
    const fetchMock = stubApi();
    const ok = fetchMock.getMockImplementation();
    if (!ok) throw new Error('stubApi set no implementation');
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === '/api/sessions/1/drafts'
        ? Response.json({ error: 'No such session' }, { status: 404 })
        : ok(url, init),
    );
    renderSession();

    expect((await screen.findByText(/Could not load the drafts/)).textContent).toContain(
      'No such session',
    );
  });

  it('keeps relative links live in a queued draft’s title, body and fix', async () => {
    stubApi([
      draft({
        id: 1,
        body: '**See [rel](/account/logout)**\n\nAnd [frag](#frag).',
        suggestedFix: 'Follow [fix](/x) instead.',
      }),
    ]);
    renderSession();

    const item = await within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole(
      'listitem',
    );
    expect(
      within(item)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toStrictEqual(['/account/logout', '#frag', '/x']);
  });

  it('marks off-diff drafts in the queue', async () => {
    stubApi([
      draft({
        id: 1,
        file: 'other.ts',
        line: 40,
        endLine: 40,
        onDiff: false,
        body: 'unchanged code',
      }),
    ]);
    renderSession();

    const item = await within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole(
      'listitem',
    );
    expect(item.textContent).toContain('other.ts:40');
    expect(within(item).getByText('off-diff').title).toBe(
      "On lines the PR didn't change, so it is posted under the review summary",
    );
  });

  it('lists posted drafts apart, as posted, with nothing left to do on them (#20)', async () => {
    stubApi([
      draft({ id: 1, body: 'still to post' }),
      draft({ id: 2, body: 'went out', state: 'posted', githubCommentId: '2000' }),
      // rebased since: it still reads as posted, not as a draft that won't be posted
      draft({ id: 3, line: 2, endLine: 2, body: 'went out too', state: 'posted', stale: true }),
    ]);
    renderSession();

    const posted = await screen.findByRole<HTMLDetailsElement>('group', { name: 'Posted (2)' });
    // drafts already out don't count towards what this post will send
    expect(screen.getByText(/drafts will be posted/).textContent).toBe(
      '1 of 1 drafts will be posted',
    );
    const cards = within(posted).getAllByRole('listitem');
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining('went out'),
      expect.stringContaining('went out too'),
    ]);
    for (const c of cards) {
      expect(c.textContent).toContain('posted');
      expect(c.textContent).not.toMatch(/won’t be/);
      expect(
        within(c).queryAllByRole('button', { name: /Edit|Delete|Accept|Discard|Undo/ }),
      ).toEqual([]);
    }
    expect(
      within(queue())
        .getAllByRole('listitem')
        .map((c) => c.textContent),
    ).toEqual([expect.stringContaining('still to post')]);
  });

  it('moves drafts to Posted as soon as their review posts (#20)', async () => {
    stubApi([
      draft({ id: 1, body: 'first' }),
      draft({ id: 2, line: 2, endLine: 2, body: 'second' }),
    ]);
    const user = userEvent.setup();
    renderSession();

    await user.click(await screen.findByRole('button', { name: 'Post review…' }));
    await user.click(await screen.findByRole('button', { name: 'Post review' }));

    expect(await screen.findByRole('group', { name: 'Posted (2)' })).toBeTruthy();
    expect(within(queue()).queryAllByRole('listitem')).toEqual([]);
  });

  describe('while the posting modal is open (#15)', () => {
    // jsdom has no scrollIntoView; selecting a draft scrolls its card into view.
    beforeEach(() => {
      Element.prototype.scrollIntoView = vi.fn();
    });
    const suggestion = (id: number) =>
      draft({
        id,
        origin: 'agent',
        agentRunId: 5,
        agentName: 'Security',
        severity: 'blocker',
        state: 'suggested',
        line: id,
        endLine: id,
        body: `**Finding ${id}**`,
      });
    const openModal = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Post review…' }));
      await screen.findByLabelText('Review summary');
      const modal = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Post review' });
      within(modal).getByRole('button', { name: 'Post review' }).focus();
      return modal;
    };
    const patches = (f: ReturnType<typeof stubApi>) =>
      f.mock.calls.filter(([, init]) => init?.method === 'PATCH');

    it('leaves the drafts behind it alone: a and d decide nothing, j and k move nothing', async () => {
      const fetchMock = stubApi([suggestion(1), suggestion(2)]);
      renderSession();
      const first = (await within(queue()).findAllByRole('listitem'))[0];
      if (!first) throw new Error('no draft');
      await userEvent.click(within(first).getByRole('heading')); // the current draft
      const current = () =>
        within(queue())
          .getAllByRole('listitem')
          .findIndex((c) => c.getAttribute('aria-current') !== null);

      await openModal();
      await userEvent.keyboard('jakd');

      expect(patches(fetchMock)).toEqual([]);
      expect(current()).toBe(0);
    });

    it('keeps the panels as they are, wherever the focus is', async () => {
      stubApi([suggestion(1)]);
      renderSession();
      const modal = await openModal();

      await userEvent.keyboard(']');
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // focus fell back to the page
      await userEvent.keyboard('][[');

      expect(modal.open).toBe(true);
      expect(screen.getByRole('dialog', { name: 'Post review' })).toBe(modal);
    });
  });

  it('shows the open file’s drafts as editor decorations', async () => {
    stubApi([
      draft({ id: 1, file: 'src/app.ts', line: 2, endLine: 4 }),
      draft({ id: 2, file: 'other.ts', line: 7, endLine: 7, onDiff: false }),
    ]);
    renderSession();

    const editor = await openFile(/src\/app\.ts/);
    const decorations = within(editor).getByRole('list', { name: 'Decorations' });
    expect(
      within(decorations)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['2-4 on']);

    await userEvent.click(screen.getByRole('button', { name: 'click head line 9' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: 'New draft on src/app.ts:9' }),
      'later',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));
    await vi.waitFor(() =>
      expect(
        within(decorations)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['2-4 on', '9-9 off']),
    );
  });

  it('asks before deleting your draft, and keeps it on Keep', async () => {
    const fetchMock = stubApi([draft({ id: 1, body: 'first' })]);
    renderSession();
    const card = await within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole(
      'listitem',
    );

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    const ask = within(card).getByRole('group', { name: 'Delete this draft?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep' }));

    expect(within(card).queryByRole('group', { name: 'Delete this draft?' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(callsTo(fetchMock, '/api/sessions/1/drafts/1', 'DELETE')).toEqual([]);
  });

  it('edits and deletes drafts from the queue', async () => {
    const fetchMock = stubApi([
      draft({ id: 1, body: 'first' }),
      draft({ id: 2, line: 2, endLine: 2, body: 'second' }),
    ]);
    renderSession();
    const [first, second] = await within(
      await screen.findByRole('list', { name: 'Draft queue' }),
    ).findAllByRole('listitem');
    if (!first || !second) throw new Error('expected two drafts in the queue');
    expect(screen.getByText('2 of 2 drafts will be posted')).toBeTruthy();

    await userEvent.click(within(first).getByRole('button', { name: 'Edit' }));
    const box = within(first).getByRole('textbox', { name: 'Edit draft' });
    await userEvent.clear(box);
    await userEvent.type(box, 'rewritten');
    await userEvent.click(within(first).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(first.textContent).toContain('rewritten'));
    expect(first.textContent).toContain('yours');
    expect(first.textContent).toContain('accepted');
    expect(within(first).getByRole('button', { name: 'Delete' })).toBeTruthy();
    expect(screen.getByText('2 of 2 drafts will be posted')).toBeTruthy();
    await userEvent.click(within(second).getByRole('button', { name: 'Delete' }));
    await userEvent.click(within(second).getByRole('button', { name: 'Delete draft' }));

    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/drafts/1', 'PATCH')[0])).toEqual({
      body: 'rewritten',
      state: 'accepted',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/2',
      expect.objectContaining({ method: 'DELETE' }),
    );
    await vi.waitFor(() => expect(within(queue()).getAllByRole('listitem')).toHaveLength(1));
    expect(within(queue()).getByRole('listitem').textContent).toContain('rewritten');
  });
});

describe('editing a suggested fix (#25)', () => {
  const firstCard = async () =>
    within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole('listitem');

  it('shows the fix in its own box while editing, and saves it with the comment', async () => {
    const fetchMock = stubApi([draft({ id: 1, body: 'first', suggestedFix: 'old()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(editBox(card).value).toBe('first');
    expect(fixBox(card).value).toBe('old()');
    await userEvent.clear(fixBox(card));
    await userEvent.type(fixBox(card), 'new()');
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ body: 'first', suggestedFix: 'new()', state: 'accepted' }),
      }),
    );
    await vi.waitFor(() =>
      expect(within(card).getByRole('figure', { name: 'Suggested fix' }).textContent).toContain(
        'new()',
      ),
    );
  });

  it('grows the fix box with its text, like the comment box', async () => {
    stubApi([draft({ id: 1, body: 'first', suggestedFix: 'old()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(fixBox(card).classList.contains('autogrow')).toBe(true);
  });

  it('labels the fix box "Suggested fix" while editing', async () => {
    stubApi([draft({ id: 1, body: 'first', suggestedFix: 'old()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(within(card).getByLabelText('Suggested fix')).toBe(fixBox(card));
  });

  it('asks before Cancel throws away a changed fix, then reopens the saved fix', async () => {
    const fetchMock = stubApi([draft({ id: 1, body: 'first', suggestedFix: 'new()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    await userEvent.type(fixBox(card), ' oops');
    await userEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(within(card).getByRole('button', { name: 'Throw away edits' }));
    expect(within(card).queryByRole('textbox', { name: 'Edit suggested fix' })).toBeNull();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(fixBox(card).value).toBe('new()');
    expect(sentPatches(fetchMock, '/api/sessions/1/drafts/1')).toEqual([]);
  });

  it('removes the fix for good when its box is emptied and saved', async () => {
    const fetchMock = stubApi([draft({ id: 1, body: 'first', suggestedFix: 'old()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    await userEvent.clear(fixBox(card));
    expect(within(card).getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(
      false,
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }));

    await vi.waitFor(() =>
      expect(sentPatches(fetchMock, '/api/sessions/1/drafts/1')).toEqual([
        { body: 'first', suggestedFix: '', state: 'accepted' },
      ]),
    );
    await vi.waitFor(() =>
      expect(within(card).queryByRole('figure', { name: 'Suggested fix' })).toBeNull(),
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(editBox(card)).toBeTruthy();
    expect(within(card).queryByRole('textbox', { name: 'Edit suggested fix' })).toBeNull();
  });

  it('keeps Save disabled while the comment is blank, whatever the fix holds', async () => {
    stubApi([draft({ id: 1, body: 'first', suggestedFix: 'old()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    await userEvent.clear(editBox(card));
    await userEvent.type(fixBox(card), ' more');
    expect(within(card).getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(
      true,
    );
  });

  it('sends only the comment when the fix was left as it was', async () => {
    const fetchMock = stubApi([draft({ id: 1, body: 'first', suggestedFix: 'old()' })]);
    renderSession();
    const card = await firstCard();

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    await userEvent.type(editBox(card), ' more');
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }));

    await vi.waitFor(() =>
      expect(sentPatches(fetchMock, '/api/sessions/1/drafts/1')).toEqual([
        { body: 'first more', state: 'accepted' },
      ]),
    );
  });

  it('treats a missing or blank fix as no fix: no figure and only the comment box', async () => {
    stubApi([
      draft({ id: 1, body: 'none', suggestedFix: null }),
      draft({ id: 2, line: 2, endLine: 2, body: 'blank', suggestedFix: ' '.repeat(3) }),
    ]);
    renderSession();
    const cards = await within(
      await screen.findByRole('list', { name: 'Draft queue' }),
    ).findAllByRole('listitem');

    for (const card of cards) {
      expect(within(card).queryByRole('figure', { name: 'Suggested fix' })).toBeNull();
      await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
      expect(editBox(card)).toBeTruthy();
      expect(within(card).queryByRole('textbox', { name: 'Edit suggested fix' })).toBeNull();
      expect(within(card).queryByText('Suggested fix')).toBeNull();
    }
  });
});

describe('suppressed drafts (#22)', () => {
  const agent = {
    origin: 'agent' as const,
    agentRunId: 1,
    agentKey: 'security',
    agentName: 'Security',
  };
  // Fresh each time: the stub server changes the drafts it is given.
  const repeats = (): Draft[] => [
    draft({
      ...agent,
      id: 1,
      severity: 'major',
      state: 'suppressed',
      line: 2,
      endLine: 2,
      body: '**SQL injection again**\n\nStill concatenated.',
      duplicateOfDraftId: 9,
      duplicateOf: {
        kind: 'draft',
        id: 9,
        state: 'discarded',
        file: 'src/app.ts',
        line: 3,
        endLine: 4,
        body: '**SQL injection**\n\nConcatenated name.',
        earlierSession: true,
      },
    }),
    draft({
      ...agent,
      id: 2,
      severity: 'minor',
      state: 'suppressed',
      line: 5,
      endLine: 5,
      body: '**Bind parameters**\n\nUse them.',
      duplicateOfThreadId: '11',
      duplicateOf: {
        kind: 'thread',
        id: '11',
        path: 'src/app.ts',
        line: 5,
        startLine: null,
        author: 'alice',
        // Markup GitHub comments carry: shown as plain text, like the thread view's summary.
        body: '<!-- bot -->\n**Use bind parameters** here.\n\nMore.',
        url: 'https://github.com/t/11',
      },
    }),
    draft({
      ...agent,
      id: 3,
      severity: 'nit',
      state: 'suppressed',
      line: 6,
      endLine: 6,
      body: '**Gone**\n\nIts original was deleted.',
      duplicateOfDraftId: 8,
      duplicateOf: { kind: 'missing', what: 'draft' },
    }),
  ];
  const suppressedGroup = () =>
    screen.findByRole<HTMLDetailsElement>('group', { name: '3 suppressed' });

  it('folds suppressed drafts into a collapsed "N suppressed" group, out of the queue and counts', async () => {
    stubApi([draft({ id: 4, body: 'mine' }), ...repeats()]);
    renderSession();

    const group = await suppressedGroup();
    expect(group.open).toBe(false);
    expect(within(group).getByText('3 suppressed').tagName).toBe('SUMMARY');
    expect(screen.getByText(/drafts will be posted/).textContent).toBe(
      '1 of 1 drafts will be posted',
    );
    expect(
      within(queue())
        .getAllByRole('listitem')
        .map((c) => c.textContent),
    ).toEqual([expect.stringContaining('mine')]);
  });

  it('shows each suppressed draft beside what it duplicates', async () => {
    stubApi(repeats());
    renderSession();

    const group = await suppressedGroup();
    await userEvent.click(within(group).getByText('3 suppressed'));
    const items = within(group).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    const [fromDraft, fromThread, missing] = items;
    if (!fromDraft || !fromThread || !missing) throw new Error('expected three items');
    expect(fromDraft.textContent).toContain('SQL injection again');
    expect(fromDraft.textContent).toContain('src/app.ts:2');
    expect(fromDraft.textContent).toContain('Duplicate of');
    expect(fromDraft.textContent).toContain('src/app.ts:3–4');
    expect(fromDraft.textContent).toContain('discarded');
    expect(fromDraft.textContent).toContain('SQL injection');
    expect(fromDraft.textContent).toContain('earlier session');
    expect(fromDraft.textContent).not.toContain('Concatenated name.');
    expect(fromThread.textContent).toContain('Bind parameters');
    expect(fromThread.textContent).toContain('alice');
    expect(fromThread.textContent).toContain('Use bind parameters here.');
    expect(fromThread.textContent).not.toContain('More.');
    expect(fromThread.textContent).not.toContain('<!--');
    expect(fromThread.textContent).not.toContain('**');
    expect(
      within(fromThread)
        .getByRole('link', { name: /GitHub thread/ })
        .getAttribute('href'),
    ).toBe('https://github.com/t/11');
    expect(missing.textContent).toContain('a draft that has since been deleted');
  });

  it('restores a suppressed draft into the queue as a suggestion', async () => {
    const fetchMock = stubApi(repeats());
    renderSession();

    const group = await suppressedGroup();
    await userEvent.click(within(group).getByText('3 suppressed'));
    const [first] = within(group).getAllByRole('listitem');
    if (!first) throw new Error('expected an item');
    await userEvent.click(within(first).getByRole('button', { name: 'Restore' }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/1/drafts/1',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ state: 'suggested' }) }),
    );
    await vi.waitFor(() =>
      expect(within(queue()).getByRole('listitem').textContent).toContain('SQL injection again'),
    );
    expect(screen.getByRole('group', { name: '2 suppressed' })).toBeTruthy();
  });

  it('says so when a restore fails, keeping the draft suppressed', async () => {
    const fetchMock = stubApi(repeats());
    const ok = fetchMock.getMockImplementation();
    if (!ok) throw new Error('stubApi set no implementation');
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? Response.json({ error: 'Restore this draft first' }, { status: 409 })
        : ok(url, init),
    );
    renderSession();

    const group = await suppressedGroup();
    await userEvent.click(within(group).getByText('3 suppressed'));
    const [first] = within(group).getAllByRole('listitem');
    if (!first) throw new Error('expected an item');
    await userEvent.click(within(first).getByRole('button', { name: 'Restore' }));

    expect((await within(first).findByRole('alert')).textContent).toContain(
      'Restore this draft first',
    );
    expect(screen.getByRole('group', { name: '3 suppressed' })).toBeTruthy();
  });

  it('marks a repeat of a discarded draft "dismissed before", with no Restore (#72)', async () => {
    stubApi(repeats().map((d) => (d.id === 1 ? { ...d, dismissedBefore: true } : d)));
    renderSession();

    const group = await suppressedGroup();
    await userEvent.click(within(group).getByText('3 suppressed'));
    const [dismissed, other] = within(group).getAllByRole('listitem');
    if (!dismissed || !other) throw new Error('expected two items');
    expect(dismissed.textContent).toContain('Dismissed before');
    expect(dismissed.textContent).toContain('SQL injection');
    expect(within(dismissed).queryByRole('button', { name: 'Restore' })).toBeNull();
    expect(other.textContent).not.toContain('Dismissed before');
    expect(within(other).getByRole('button', { name: 'Restore' })).toBeTruthy();
  });

  it('shows no suppressed group when nothing was suppressed', async () => {
    stubApi([draft({ id: 4, body: 'mine' })]);
    renderSession();

    await within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole('listitem');
    expect(screen.queryByRole('group', { name: /suppressed/ })).toBeNull();
  });
});

describe('follow-ups (#23)', () => {
  const comment = (id: string, author: string, body: string) => ({
    id,
    author,
    body,
    createdAt: '2026-11-27T10:00:00Z',
    url: `https://github.com/acme/widgets/pull/7#discussion_r${id}`,
  });
  const thread = {
    missing: false as const,
    url: 'https://github.com/acme/widgets/pull/7#discussion_r101',
    path: 'src/app.ts',
    line: 2,
    startLine: null,
    fileLevel: false,
    resolved: false,
    outdated: false,
    comments: [
      comment('101', 'me', 'Rename **x**.'),
      comment('102', 'octocat', 'No, it is fine. <img src="x" onerror="alert(1)">'),
      comment('103', 'octocat', 'And another thing.'),
    ],
    answering: '102',
  };
  // Fresh each time: the stub server changes the drafts it is given.
  const followUp = (over: Partial<Draft> = {}): Draft =>
    draft({
      id: 7,
      origin: 'agent',
      agentRunId: 3,
      agentKey: 'follow-up',
      agentName: 'Follow-up',
      state: 'suggested',
      line: 2,
      endLine: 2,
      onDiff: false,
      body: 'Fair point, thanks.',
      followUp: { threadNodeId: 'PRRT_1', commentId: '102' },
      thread,
      ...over,
    });
  const group = () => screen.findByRole('region', { name: 'Follow-ups (1)' });

  it('lists follow-ups apart, with the Follow-up badge, the thread inline and a link to it on GitHub', async () => {
    stubApi([draft({ id: 4, body: 'mine' }), followUp()]);
    renderSession();

    const fu = await group();
    const [card] = within(fu).getAllByRole('listitem');
    if (!card) throw new Error('expected a follow-up card');
    expect(within(card).getByText('Follow-up', { selector: '.badge' })).toBeTruthy();
    expect(card.textContent).toContain('Fair point, thanks.');
    const replies = within(card).getByRole('list', { name: 'Thread' });
    expect(
      within(replies)
        .getAllByRole('listitem')
        .map((c) => c.textContent),
    ).toEqual([
      expect.stringMatching(/^me.*Rename x\./),
      expect.stringMatching(/^octocat.*replying to this.*No, it is fine\./),
      expect.stringMatching(/^octocat.*And another thing\./),
    ]);
    expect(within(replies).getByText('x').tagName).toBe('STRONG'); // Markdown
    expect(card.querySelector('img')).toBeNull(); // raw HTML is not rendered
    const link = within(card).getByRole('link', { name: 'View thread on GitHub' });
    expect(link.getAttribute('href')).toBe(thread.url);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(card.textContent).toContain('src/app.ts:2');
    // Not in the queue or the code's decorations; counted among the drafts, not yet to be posted (#24).
    expect(
      within(queue())
        .getAllByRole('listitem')
        .map((c) => c.textContent),
    ).toEqual([expect.stringContaining('mine')]);
    expect(screen.getByText(/drafts will be posted/).textContent).toBe(
      '1 of 2 drafts will be posted',
    );
    const editor = await openFile(/src\/app\.ts/);
    expect(
      within(within(editor).getByRole('list', { name: 'Decorations' }))
        .queryAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['1-1 on']);
  });

  it('counts an accepted follow-up among the drafts that will be posted, in the list and on the Drafts switch', async () => {
    stubApi([draft({ id: 4, body: 'mine' }), followUp({ state: 'accepted' })]);
    renderSession();
    await screen.findByRole('region', { name: 'Follow-ups (1)' });

    expect(screen.getByText(/drafts will be posted/).textContent).toBe(
      '2 of 2 drafts will be posted',
    );
    expect(screen.getByRole('button', { name: /^Drafts/ }).textContent).toBe('Drafts 2/2');
  });

  it('accepts, discards and edits a follow-up like any draft', async () => {
    const fetchMock = stubApi([followUp()]);
    renderSession();
    const fu = await group();

    await userEvent.click(within(fu).getByRole('button', { name: 'Add to review' }));
    expect(await within(fu).findByText('accepted')).toBeTruthy();
    await userEvent.click(within(fu).getByRole('button', { name: /Undo/ }));
    await userEvent.click(await within(fu).findByRole('button', { name: 'Discard' }));
    expect(await within(fu).findByText('discarded')).toBeTruthy();

    const patches = fetchMock.mock.calls
      .filter(([url, init]) => url === '/api/sessions/1/drafts/7' && init?.method === 'PATCH')
      .map(([, init]) => sentBody(init));
    expect(patches).toEqual([
      '{"state":"accepted"}',
      '{"state":"suggested"}',
      '{"state":"discarded"}',
    ]);
    expect(screen.getByRole('region', { name: 'Follow-ups (1)' })).toBeTruthy();
  });

  it('edits a follow-up in the comment box alone, with no fix box (#25)', async () => {
    stubApi([followUp()]);
    renderSession();
    const fu = await group();

    await userEvent.click(within(fu).getByRole('button', { name: 'Edit' }));
    expect(within(fu).getByRole('textbox', { name: 'Edit draft' })).toBeTruthy();
    expect(within(fu).queryByRole('textbox', { name: 'Edit suggested fix' })).toBeNull();
  });

  it('shows a comment on a whole file by its path alone, and a thread since resolved', async () => {
    stubApi([
      followUp({
        line: 1,
        endLine: 1,
        thread: { ...thread, fileLevel: true, line: 1, resolved: true },
      }),
    ]);
    renderSession();

    const card = within(await group()).getAllByRole('listitem')[0];
    expect(card?.textContent).toContain('src/app.ts (whole file)');
    expect(card?.textContent).not.toContain('src/app.ts:1');
    expect(within(card ?? document.body).getByText('resolved').className).toContain('badge');
  });

  it('shows a follow-up that opens with a bold line in full', async () => {
    stubApi([followUp({ body: '**You are right, conceded.**\n\nI will drop this.' })]);
    renderSession();

    const card = within(await group()).getAllByRole('listitem')[0];
    expect(card?.textContent).toContain('You are right, conceded.');
    expect(card?.textContent).toContain('I will drop this.');
  });

  it('says so when the thread is no longer on the PR', async () => {
    stubApi([followUp({ thread: { missing: true } })]);
    renderSession();

    expect((await group()).textContent).toContain('The thread is no longer on the PR.');
  });

  it('shows no follow-ups section when there are none', async () => {
    stubApi([draft({ id: 4, body: 'mine' })]);
    renderSession();

    await within(await screen.findByRole('list', { name: 'Draft queue' })).findByRole('listitem');
    expect(screen.queryByRole('region', { name: /Follow-ups/ })).toBeNull();
  });
});

describe('badge and state tooltips (#113)', () => {
  const pill = (card: HTMLElement, state: string) =>
    within(card).getByText(state, { selector: '.draft-state' });

  it('gives the "yours" badge a title', async () => {
    stubApi([draft({ id: 1 })]);
    renderSession();

    const card = await within(queue()).findByRole('listitem');
    expect(within(card).getByText('yours').title).not.toBe('');
  });

  it('gives every state pill a title', async () => {
    stubApi([
      draft({ id: 1, state: 'suggested', body: 'to decide' }),
      draft({ id: 2, line: 2, endLine: 2, body: 'kept' }),
      draft({ id: 3, line: 3, endLine: 3, state: 'discarded', body: 'dropped' }),
      draft({ id: 4, line: 4, endLine: 4, state: 'posted', body: 'went out' }),
    ]);
    renderSession();

    await screen.findByRole('group', { name: 'Posted (1)' });
    const card = (text: string) => {
      const found = screen.getAllByRole('listitem').find((c) => c.textContent.includes(text));
      if (!found) throw new Error(`no card with ${text}`);
      return found;
    };
    expect(pill(card('to decide'), 'suggested').title).not.toBe('');
    expect(pill(card('kept'), 'accepted').title).toMatch(/\bpost\b/);
    expect(pill(card('dropped'), 'discarded').title).not.toBe('');
    expect(pill(card('went out'), 'posted').title).not.toBe('');
  });

  it('says a stale accepted draft is left out, not that it goes in the review', async () => {
    stubApi([draft({ id: 1, stale: true })]);
    renderSession();

    const card = await within(queue()).findByRole('listitem');
    const title = pill(card, 'accepted').title;
    expect(title).not.toMatch(/Goes in the review/);
    expect(title).toMatch(/won’t be posted|left out/i);
  });

  it('says a suppressed draft is held back as a repeat of a prior issue', async () => {
    stubApi([
      draft({
        id: 1,
        state: 'suppressed',
        body: 'again',
        duplicateOf: { kind: 'missing', what: 'draft' },
      }),
    ]);
    renderSession();

    const group = await screen.findByRole('group', { name: '1 suppressed' });
    await userEvent.click(within(group).getByText('1 suppressed'));
    const card = within(group).getByRole('listitem');
    expect(pill(card, 'suppressed').title).toBe('Held back as a repeat of a prior issue');
  });

  it('says an accepted draft goes out when you export the review in a local session', async () => {
    stubApi([draft({ id: 1 })]);
    renderSession(aSession({ kind: 'local', prNumber: 0 }));

    const card = await within(queue()).findByRole('listitem');
    expect(pill(card, 'accepted').title).toMatch(/\bexport\b/);
  });
});
