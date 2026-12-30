import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NOTHING_TO_POST } from '../../shared/review';
import type { Draft } from '../api';
import { useDraftEdit } from '../sessionState/draftEdits';
import { appStyles } from '../testing/appStyles';
import { aDraft } from '../testing/builders';
import { callsTo, sentJson } from '../testing/fetchCalls';
import { SessionProviders } from '../testing/sessionProviders';
import { PostReview } from './PostReview';

afterEach(() => {
  document.head.replaceChildren();
});

const preview = {
  comments: [
    { path: 'src/app.ts', line: 2, endLine: 2, body: 'Why uppercase?', draftIds: [1, 4] },
    { path: 'src/app.ts', line: 4, endLine: 6, body: 'Extract this', draftIds: [2] },
  ],
  body: '**Comments outside the diff**',
  outsideDiff: '',
  summaryDraftIds: [3],
  followUps: [],
  ownPr: false,
  leftOut: { undecided: 0, stale: 0 },
};

const plain = {
  comments: [{ path: 'src/app.ts', line: 2, endLine: 2, body: 'why uppercse', draftIds: [1] }],
  body: '',
  outsideDiff: '',
  summaryDraftIds: [],
  followUps: [],
  ownPr: false,
  leftOut: { undecided: 0, stale: 0 },
  reviewStillRunning: false,
};

const empty = { ...plain, comments: [], leftOut: { undecided: 4, stale: 0 } };

// An accepted follow-up (#24): a reply in your thread on src/app.ts:2, answering octocat's reply.
const followUp = (draftId: number, over: object = {}) => ({
  draftId,
  threadNodeId: 'PRRT_1',
  body: 'It still **stands**.',
  thread: {
    missing: false,
    url: 'https://github.com/acme/widgets/pull/7#discussion_r101',
    path: 'src/app.ts',
    line: 2,
    startLine: null,
    fileLevel: false,
    resolved: false,
    outdated: false,
    comments: [
      {
        id: '101',
        author: 'me',
        body: 'Rename `x`.',
        createdAt: '2026-11-27T10:00:00Z',
        url: 'https://github.com/acme/widgets/pull/7#discussion_r101',
      },
      {
        id: '102',
        author: 'octocat',
        body: 'No, `x` is fine.',
        createdAt: '2026-11-27T10:01:00Z',
        url: 'https://github.com/acme/widgets/pull/7#discussion_r102',
      },
    ],
    answering: '102',
  },
  ...over,
});

const posted = {
  id: 1,
  sessionId: 1,
  githubReviewId: '9001',
  event: 'APPROVE',
  url: 'https://github.com/acme/widgets/pull/7#r-9001',
  postedAt: '2026-11-28T10:00:00.000Z',
};

interface ApiOpts {
  consolidate?: (init: RequestInit) => Promise<Response>;
  postPreview?: () => Promise<Response>;
  post?: () => Promise<Response>;
  previous?: object[];
}

function stubApi(opts: ApiOpts = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/sessions/1/consolidated-preview' && init?.method === 'POST') {
      return opts.consolidate ? opts.consolidate(init) : Response.json(preview);
    }
    if (url === '/api/sessions/1/post-preview')
      return opts.postPreview ? opts.postPreview() : Response.json(plain);
    const method = init?.method ?? 'GET';
    if (url === '/api/sessions/1/posted-reviews' && method === 'GET')
      return Response.json(opts.previous ?? []);
    if (url === '/api/sessions/1/posted-reviews' && method === 'POST') {
      return opts.post ? opts.post() : Response.json(posted);
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const postCalls = (f: ReturnType<typeof stubApi>) => callsTo(f, '/api/sessions/1/posted-reviews');

const renderPostReview = (reloadDrafts = () => {}) =>
  render(<PostReview sessionId={1} headSha="h" drafts={[]} reloadDrafts={reloadDrafts} />, {
    wrapper: SessionProviders,
  });

// A controllable EventSource for the session's SSE stream.
function stubEvents() {
  const listeners = new Map<string, (e: MessageEvent) => void>();
  vi.stubGlobal(
    'EventSource',
    class {
      constructor(public url: string) {}
      addEventListener(type: string, fn: (e: MessageEvent) => void) {
        listeners.set(type, fn);
      }
      close() {}
    },
  );
  return (type: string, data: unknown) =>
    act(() => listeners.get(type)?.(new MessageEvent(type, { data: JSON.stringify(data) })));
}

const run = (status: string, agentKey = 'security') => ({ id: 1, agentKey, status });

// The posting modal (#15); only there while it is open.
const dialog = () => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Post review' });
const comment = (where: string) => screen.findByRole('article', { name: `Comment on ${where}` });
const commentBox = (where: string) =>
  screen.getByRole<HTMLTextAreaElement>('textbox', { name: `Comment on ${where}` });
const findCommentBox = (where: string) =>
  screen.findByRole('textbox', { name: `Comment on ${where}` });
const postButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Post review' });

// The app's real stylesheet, for tests of the form's computed style.
function loadStyles() {
  const style = document.createElement('style');
  style.textContent = appStyles();
  document.head.append(style);
}

const twoUndecided = { undecided: 2, stale: 0 };
const twoUndecidedLine = "2 suggestions are still undecided and won't be posted.";
const fourUndecidedPreview = async () =>
  Response.json({ ...plain, leftOut: { undecided: 4, stale: 0 } });
const fourUndecidedLine = "4 suggestions are still undecided and won't be posted.";

const expectPostable = (postable: boolean) => {
  expect(postButton().disabled).toBe(!postable);
  expect(screen.queryByText(NOTHING_TO_POST) === null).toBe(postable);
};

async function openEmpty({ over = {}, previous }: { over?: object; previous?: object[] } = {}) {
  const fetchMock = stubApi({
    consolidate: async () => Response.json({ ...empty, ...over }),
    ...(previous !== undefined && { previous }),
  });
  const user = userEvent.setup();
  renderPostReview();
  await user.click(screen.getByRole('button', { name: 'Post review…' }));
  await screen.findByLabelText('Review summary');
  return { fetchMock, user };
}

const OUTSIDE_DIFF = [
  '[src/lib.ts:3](https://github.com/acme/widgets/blob/h/src/lib.ts#L3)',
  '```ts\nconst x = 1;\n```',
  'Rename `x`.',
].join('\n\n');

const outsideDiffSection = () => screen.getByRole('region', { name: 'Comments outside the diff' });

const pinnedFooter = () =>
  [...screen.getByRole('form', { name: 'Review preview' }).children].find(
    (el) => getComputedStyle(el).position === 'sticky',
  );

describe('PostReview', () => {
  it('consolidates, then posts nothing until the preview is confirmed, then posts the edited review once', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderPostReview();

    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await comment('src/app.ts:2');
    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')[0])).toEqual({
      polishMine: false,
    });
    expect(postCalls(fetchMock)).toEqual([]);

    const summary = screen.getByLabelText('Review summary');
    await user.type(summary, '\nLooks good');
    await user.click(screen.getByLabelText('Approve'));
    expect(postCalls(fetchMock)).toEqual([]);

    await user.click(postButton());

    expect(await within(dialog()).findByText(/Review posted/)).toBeTruthy();
    expect(document.querySelector('[data-fox="hop"]')).not.toBeNull();
    expect(
      within(dialog())
        .getByRole('link', { name: /View on GitHub/ })
        .getAttribute('href'),
    ).toBe(posted.url);
    const calls = postCalls(fetchMock);
    expect(calls).toHaveLength(1);
    // Each comment names its drafts, and the summary's drafts go too, so they become posted (#20).
    expect(sentJson(calls[0])).toEqual({
      event: 'APPROVE',
      body: '**Comments outside the diff**\nLooks good',
      comments: [
        {
          path: 'src/app.ts',
          line: 2,
          endLine: 2,
          body: 'Why uppercase?',
          draftIds: [1, 4],
        },
        { path: 'src/app.ts', line: 4, endLine: 6, body: 'Extract this', draftIds: [2] },
      ],
      summaryDraftIds: [3],
      followUpDraftIds: [],
    });
  });

  it('posts an inline comment as edited in the preview, under the same drafts, without changing a draft', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    const field = await findCommentBox('src/app.ts:2');

    await user.clear(field);
    await user.type(field, 'Edited here');
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      comments: [
        { path: 'src/app.ts', line: 2, endLine: 2, body: 'Edited here', draftIds: [1, 4] },
        { path: 'src/app.ts', line: 4, endLine: 6, body: 'Extract this', draftIds: [2] },
      ],
    });
    expect(
      [1, 4].flatMap((id) => callsTo(fetchMock, `/api/sessions/1/drafts/${id}`, 'PATCH')),
    ).toEqual([]);
  });

  it('keeps the summary edit and the review type when a comment is edited after them', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.type(await screen.findByLabelText('Review summary'), ' edited');
    await user.click(screen.getByLabelText('Approve'));

    await user.type(commentBox('src/app.ts:4–6'), '!');
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      event: 'APPROVE',
      body: '**Comments outside the diff** edited',
      comments: [{ body: 'Why uppercase?' }, { body: 'Extract this!' }],
    });
  });

  it('lets you post an inline comment with a blank summary', async () => {
    stubApi({ consolidate: () => new Promise(() => {}) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.click(
      await screen.findByRole('button', { name: 'Skip: use unconsolidated preview' }),
    );
    await comment('src/app.ts:2');

    expectPostable(true);
  });

  it('lets you edit and post the comments of the unconsolidated preview', async () => {
    const fetchMock = stubApi({ consolidate: () => new Promise(() => {}) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.click(
      await screen.findByRole('button', { name: 'Skip: use unconsolidated preview' }),
    );

    await user.type(await findCommentBox('src/app.ts:2'), '?');
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      comments: [{ body: 'why uppercse?', draftIds: [1] }],
    });
  });

  it('asks before a rebuild replaces an edited comment, and keeps the edit when you say no', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.type(await findCommentBox('src/app.ts:2'), '!');

    await user.click(screen.getByRole('button', { name: 'Rebuild preview' }));

    const ask = screen.getByRole('group', { name: 'Rebuild and replace your edits?' });
    expect(ask.textContent).toContain(
      'Rebuilding updates the comments and replaces your edits to them. Your summary stays.',
    );
    await user.click(within(ask).getByRole('button', { name: 'Don’t rebuild' }));
    expect(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')).toHaveLength(1);
    expect(commentBox('src/app.ts:2').value).toBe('Why uppercase?!');
  });

  it('will not post while an inline comment is empty or only spaces, and names it', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    const field = await findCommentBox('src/app.ts:2');

    await user.clear(field);
    expect(postButton().disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch('Comment on src/app.ts:2');
    expect(screen.queryByText(NOTHING_TO_POST)).toBeNull();

    await user.type(field, 'Back');
    expect(postButton().disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.clear(field);
    await user.type(field, '  \n');
    expect(postButton().disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch('Comment on src/app.ts:2');
  });

  it('names two comments at one place apart, and says which one is empty', async () => {
    const twoAtOnePlace = {
      ...preview,
      comments: [
        { path: 'src/app.ts', line: 2, endLine: 2, body: 'Mine', draftIds: [1] },
        { path: 'src/app.ts', line: 2, endLine: 2, body: 'Agent', draftIds: [2] },
      ],
    };
    stubApi({ consolidate: async () => Response.json(twoAtOnePlace) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    const second = await findCommentBox('src/app.ts:2 (2 of 2)');

    await user.clear(second);

    expect(commentBox('src/app.ts:2 (1 of 2)')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(
      'Comment on src/app.ts:2 (2 of 2) is empty',
    );
    expect(screen.getByRole('alert').textContent).not.toMatch('(1 of 2)');
  });

  it('shows each follow-up under its thread, apart from the inline comments, and posts it by its draft id', async () => {
    const fetchMock = stubApi({
      consolidate: async () => Response.json({ ...preview, followUps: [followUp(7)] }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const section = await screen.findByRole('region', { name: 'Follow-ups' });
    const reply = within(section).getByRole('article', { name: 'Follow-up on src/app.ts:2' });
    const thread = within(reply).getByRole('list', { name: 'Thread' });
    const [root, answered] = within(thread).getAllByRole('listitem');
    expect(root?.textContent).toContain('me');
    expect(root?.textContent).toContain('Rename x.');
    expect(root?.textContent).not.toContain('replying to this');
    expect(answered?.textContent).toContain('octocat');
    expect(answered?.textContent).toContain('replying to this');
    expect(
      within(reply).getByRole('link', { name: 'View thread on GitHub' }).getAttribute('href'),
    ).toBe('https://github.com/acme/widgets/pull/7#discussion_r101');
    expect(within(reply).getByText('src/app.ts:2')).toBeTruthy(); // where the thread is, visibly
    expect(within(reply).getByText('stands').tagName).toBe('STRONG'); // your reply, as Markdown
    // Not among the inline comments, which are grouped by file.
    expect(
      within(screen.getByRole('region', { name: 'src/app.ts' })).queryByText(/still/),
    ).toBeNull();

    await user.click(postButton());

    expect(within(section).queryByRole('textbox')).toBeNull();

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({ followUpDraftIds: [7] });
  });

  it('posts a review of follow-ups only', async () => {
    const fetchMock = stubApi({
      consolidate: async () =>
        Response.json({
          comments: [],
          body: '',
          outsideDiff: '',
          summaryDraftIds: [],
          followUps: [followUp(7)],
          ownPr: false,
          leftOut: { undecided: 0, stale: 0 },
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByRole('region', { name: 'Follow-ups' });
    expectPostable(true);

    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      comments: [],
      summaryDraftIds: [],
      followUpDraftIds: [7],
    });
  });

  it("won't post two follow-ups that reply to one thread, and says to discard one", async () => {
    stubApi({
      consolidate: async () =>
        Response.json({ ...preview, followUps: [followUp(7), followUp(8, { body: 'Newer' })] }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const section = await screen.findByRole('region', { name: 'Follow-ups' });
    expect(within(section).getAllByRole('article')).toHaveLength(2);
    expect(within(dialog()).getByRole('alert').textContent).toBe(
      'Two follow-ups reply to one thread: discard one before posting.',
    );
    expect(screen.queryByText(NOTHING_TO_POST)).toBeNull();
    expect(postButton().disabled).toBe(true);
  });

  it("says when a follow-up's thread is no longer on the PR", async () => {
    stubApi({
      consolidate: async () =>
        Response.json({ ...preview, followUps: [followUp(7, { thread: { missing: true } })] }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const section = await screen.findByRole('region', { name: 'Follow-ups' });
    expect(within(section).getByText('The thread is no longer on the PR.')).toBeTruthy();
    expect(within(section).getByRole('article', { name: 'Follow-up' })).toBeTruthy();
  });

  it('posts follow-ups on different threads together', async () => {
    const fetchMock = stubApi({
      consolidate: async () =>
        Response.json({
          ...preview,
          followUps: [followUp(7), followUp(8, { threadNodeId: 'PRRT_2' })],
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByRole('region', { name: 'Follow-ups' });

    expect(within(dialog()).queryByRole('alert')).toBeNull();
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({ followUpDraftIds: [7, 8] });
  });

  it('names a follow-up on a whole file by its path alone', async () => {
    const fu = followUp(7);
    stubApi({
      consolidate: async () =>
        Response.json({
          ...preview,
          followUps: [{ ...fu, thread: { ...fu.thread, fileLevel: true } }],
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const section = await screen.findByRole('region', { name: 'Follow-ups' });
    const reply = within(section).getByRole('article', { name: 'Follow-up on src/app.ts' });
    expect(within(reply).getByText('src/app.ts (whole file)')).toBeTruthy();
  });

  it('asks for your own comments to be polished too when "Polish mine too" is ticked', async () => {
    const fetchMock = stubApi();
    const user = userEvent.setup();
    renderPostReview();

    await user.click(screen.getByLabelText('Polish mine too'));
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');

    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')[0])).toEqual({
      polishMine: true,
    });
  });

  it.each([
    [{ undecided: 1, stale: 0 }, "1 suggestion is still undecided and won't be posted."],
    [{ undecided: 3, stale: 0 }, "3 suggestions are still undecided and won't be posted."],
    [{ undecided: 0, stale: 1 }, "1 accepted draft is stale and won't be posted."],
    [{ undecided: 0, stale: 2 }, "2 accepted drafts are stale and won't be posted."],
    [
      { undecided: 1, stale: 1 },
      "1 suggestion is still undecided and 1 accepted draft is stale; they won't be posted.",
    ],
    [
      { undecided: 1, stale: 2 },
      "1 suggestion is still undecided and 2 accepted drafts are stale; they won't be posted.",
    ],
    [
      { undecided: 2, stale: 1 },
      "2 suggestions are still undecided and 1 accepted draft is stale; they won't be posted.",
    ],
  ])('says what is left out of the review for %o', async (leftOut, line) => {
    stubApi({ consolidate: async () => Response.json({ ...preview, leftOut }) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect((await screen.findByText(/won't be posted/)).textContent).toBe(line);
  });

  it('says nothing about left-out drafts when none are left out', async () => {
    loadStyles();
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByRole('button', { name: 'Post review' });

    expect(screen.queryByText(/won't be posted/)).toBeNull();
    expect(pinnedFooter()?.querySelector('[role=status]')).toBeNull();
  });

  it('puts the left-out line in the pinned footer, muted, above Post review', async () => {
    loadStyles();
    stubApi({
      consolidate: async () => Response.json({ ...preview, leftOut: { undecided: 1, stale: 2 } }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const line = await screen.findByText(/won't be posted/);
    expect(pinnedFooter()?.contains(line)).toBe(true);
    expect(
      line.compareDocumentPosition(postButton()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(line.className).toContain('muted');
  });

  it('will not post an empty review, and says so in the pinned footer after the left-out line', async () => {
    loadStyles();
    const { fetchMock, user } = await openEmpty();

    const line = screen.getByText(NOTHING_TO_POST);
    const leftOut = screen.getByText(fourUndecidedLine);
    expect(postButton().disabled).toBe(true);
    expect(line.getAttribute('role')).toBe('status');
    expect(line.className).not.toContain('muted');
    expect(pinnedFooter()?.contains(line)).toBe(true);
    expect(pinnedFooter()?.contains(leftOut)).toBe(true);
    expect(leftOut.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      line.compareDocumentPosition(postButton()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(postButton());
    expect(postCalls(fetchMock)).toHaveLength(0);
  });

  it('lets you post once you write a summary, but not a blank one', async () => {
    const { fetchMock, user } = await openEmpty();
    const summary = screen.getByLabelText('Review summary');

    await user.type(summary, 'Summary only');
    expectPostable(true);
    await user.clear(summary);
    expectPostable(false);
    await user.type(summary, '   \n\t ');
    expectPostable(false);
    await user.clear(summary);
    await user.type(summary, 'Summary only');
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      event: 'COMMENT',
      body: 'Summary only',
      comments: [],
    });
  });

  it('lets you post a bare Approve, but not a bare Comment or Request changes', async () => {
    const { fetchMock, user } = await openEmpty();

    await user.click(screen.getByLabelText('Approve'));
    expectPostable(true);
    await user.click(screen.getByLabelText('Comment'));
    expectPostable(false);
    await user.click(screen.getByLabelText('Request changes'));
    expectPostable(false);
    await user.click(screen.getByLabelText('Approve'));
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({ event: 'APPROVE', body: '' });
  });

  it("will not post an empty review on the viewer's own PR", async () => {
    await openEmpty({ over: { ownPr: true } });

    expectPostable(false);
  });

  it('lets you post comments outside the diff with a blank summary', async () => {
    const { fetchMock, user } = await openEmpty({
      over: { outsideDiff: 'x', summaryDraftIds: [3] },
    });

    expectPostable(true);
    const summary = screen.getByLabelText('Review summary');
    await user.type(summary, 'Gone soon');
    await user.clear(summary);
    expectPostable(true);
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      body: '**Comments outside the diff**\n\nx',
      summaryDraftIds: [3],
    });
  });

  it('shows comments outside the diff apart from an empty summary, rendered and read-only', async () => {
    await openEmpty({ over: { outsideDiff: OUTSIDE_DIFF, summaryDraftIds: [3] } });

    expect(screen.getByLabelText<HTMLTextAreaElement>('Review summary').value).toBe('');
    const section = outsideDiffSection();
    expect(within(section).getByText('Posted under your summary.')).toBeTruthy();
    expect(within(section).getByRole('link', { name: 'src/lib.ts:3' }).getAttribute('href')).toBe(
      'https://github.com/acme/widgets/blob/h/src/lib.ts#L3',
    );
    expect(section.querySelector(':scope pre code')?.textContent).toContain('const x = 1;');
    expect(within(section).getByText('x').tagName).toBe('CODE');
    expect(section.textContent).not.toContain('```');
    expect(within(section).queryByRole('textbox')).toBeNull();
  });

  it('posts your summary with the comments outside the diff under it', async () => {
    const { fetchMock, user } = await openEmpty({
      over: { outsideDiff: OUTSIDE_DIFF, summaryDraftIds: [3] },
    });

    await user.type(screen.getByLabelText('Review summary'), 'Looks good');
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      body: `Looks good\n\n**Comments outside the diff**\n\n${OUTSIDE_DIFF}`,
      summaryDraftIds: [3],
    });
  });

  it('shows no comments outside the diff section when there are none', async () => {
    await openEmpty();

    expect(screen.queryByRole('region', { name: 'Comments outside the diff' })).toBeNull();
    expect(screen.queryByText('Posted under your summary.')).toBeNull();
  });

  it.each([
    ['Skip: use unconsolidated preview', () => new Promise<Response>(() => {})],
    [
      'Continue without Claude',
      async () => Response.json({ error: 'Consolidation failed' }, { status: 502 }),
    ],
  ])('will not post an empty review from "%s"', async (button, consolidate) => {
    loadStyles();
    stubApi({ consolidate, postPreview: async () => Response.json(empty) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.click(await screen.findByRole('button', { name: button }));
    await screen.findByLabelText('Review summary');

    expectPostable(false);
    expect(pinnedFooter()?.contains(screen.getByText(NOTHING_TO_POST))).toBe(true);
  });

  it('will not post an empty review while a reviewer runs, and says both', async () => {
    const emit = stubEvents();
    await openEmpty();

    emit('run', run('working'));

    expect(within(dialog()).getByText(/The review is still running/)).toBeTruthy();
    expectPostable(false);
  });

  it('will not post another review that is empty, until a summary is written', async () => {
    const { user } = await openEmpty({ previous: [posted] });
    expect(screen.getByText(/A review was already posted for this session/)).toBeTruthy();
    expectPostable(false);

    await user.click(screen.getByLabelText('Post another review'));
    expectPostable(false);
    await user.type(screen.getByLabelText('Review summary'), 'More');
    expectPostable(true);
  });

  it('shows the server refusing an empty review and stays open', async () => {
    stubApi({
      post: async () => Response.json({ error: NOTHING_TO_POST }, { status: 422 }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await comment('src/app.ts:2');

    await user.click(postButton());

    expect((await within(dialog()).findByRole('alert')).textContent).toBe(
      `Posting failed: ${NOTHING_TO_POST}`,
    );
    expect(dialog().open).toBe(true);
  });

  it('keeps the left-out line, as a status, while posting and after a failed post', async () => {
    loadStyles();
    let fail!: () => void;
    stubApi({
      consolidate: async () => Response.json({ ...preview, leftOut: twoUndecided }),
      post: () =>
        new Promise((resolve) => {
          fail = () => resolve(Response.json({ error: 'Bad gateway' }, { status: 502 }));
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    expect((await screen.findByText(twoUndecidedLine)).getAttribute('role')).toBe('status');

    await user.click(screen.getByRole('button', { name: 'Post review' }));
    await screen.findByText('Posting review to GitHub');
    expect(pinnedFooter()?.contains(screen.getByText(twoUndecidedLine))).toBe(true);

    fail();
    await screen.findByRole('alert');
    expect(pinnedFooter()?.contains(screen.getByText(twoUndecidedLine))).toBe(true);
  });

  it('says what is left out in the unconsolidated preview too', async () => {
    stubApi({
      consolidate: () => new Promise(() => {}),
      postPreview: async () => Response.json({ ...plain, leftOut: twoUndecided }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.click(
      await screen.findByRole('button', { name: 'Skip: use unconsolidated preview' }),
    );

    const line = await screen.findByText(twoUndecidedLine);
    expect(line.getAttribute('role')).toBe('status');
  });

  it('posts as before whatever is left out: same fields, no confirmation', async () => {
    const fetchMock = stubApi({
      consolidate: async () => Response.json({ ...preview, leftOut: { undecided: 3, stale: 1 } }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByText(/won't be posted/);

    expect(postButton().disabled).toBe(false);
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(postCalls(fetchMock)).toHaveLength(1);
    expect(sentJson(postCalls(fetchMock)[0])).toEqual({
      event: 'COMMENT',
      body: preview.body,
      comments: preview.comments,
      summaryDraftIds: preview.summaryDraftIds,
      followUpDraftIds: [],
    });
  });

  it("disables Approve and Request changes on the viewer's own PR and says why", async () => {
    stubApi({ consolidate: async () => Response.json({ ...preview, ownPr: true }) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const approve = await screen.findByLabelText<HTMLInputElement>('Approve');
    const requestChanges = screen.getByLabelText<HTMLInputElement>('Request changes');
    const commentChoice = screen.getByLabelText<HTMLInputElement>('Comment');
    expect(approve.disabled).toBe(true);
    expect(requestChanges.disabled).toBe(true);
    expect(commentChoice.disabled).toBe(false);
    expect(commentChoice.checked).toBe(true);
    expect(
      screen.getAllByText("GitHub doesn't allow approving or requesting changes on your own PR"),
    ).toHaveLength(1);
    // The reason is tied to each refused option, so a screen reader gives it with the disabled choice.
    for (const refused of [approve, requestChanges]) {
      const describedBy = refused.getAttribute('aria-describedby') ?? '';
      expect(document.querySelector(`#${CSS.escape(describedBy)}`)?.textContent).toBe(
        "GitHub doesn't allow approving or requesting changes on your own PR",
      );
    }
  });

  it('puts the own-PR reason under the review types, inside the Review type box', async () => {
    stubApi({ consolidate: async () => Response.json({ ...preview, ownPr: true }) });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const box = within(await screen.findByRole('group', { name: 'Review type' }));
    const reason = box.getByText(
      "GitHub doesn't allow approving or requesting changes on your own PR",
    );
    const line = box.getByLabelText('Comment').closest('.row');
    expect(line?.querySelectorAll('input[type="radio"]')).toHaveLength(3);
    expect(line?.contains(reason)).toBe(false);
  });

  it("offers every review type on someone else's PR without the explanation", async () => {
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect((await screen.findByLabelText<HTMLInputElement>('Approve')).disabled).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>('Request changes').disabled).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>('Comment').disabled).toBe(false);
    expect(
      screen.queryByText("GitHub doesn't allow approving or requesting changes on your own PR"),
    ).toBeNull();
  });

  it('defaults to Comment and labels multi-line comments with their range', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect(await comment('src/app.ts:4–6')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Comment').checked).toBe(true);
  });

  it('previews the summary and each comment as rendered Markdown', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');

    await user.click(screen.getByRole('button', { name: 'Preview Review summary' }));
    expect(screen.queryByLabelText('Review summary')).toBeNull();
    expect(screen.getByText('Comments outside the diff').tagName).toBe('STRONG');

    await user.click(screen.getByRole('button', { name: 'Write Review summary' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Review summary').value).toBe(
      '**Comments outside the diff**',
    );

    // The text box grows to fit its text, through CSS.
    expect(screen.getByLabelText('Review summary').classList.contains('autogrow')).toBe(true);

    // Clicking Preview a second time closes the preview again.
    await user.click(screen.getByRole('button', { name: 'Preview Review summary' }));
    expect(screen.queryByLabelText('Review summary')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Preview Review summary' }));
    expect(screen.getByLabelText('Review summary')).toBeTruthy();

    await user.type(commentBox('src/app.ts:2'), ' **x**');
    await user.click(screen.getByRole('button', { name: 'Preview Comment on src/app.ts:2' }));
    expect(screen.getByText('x').tagName).toBe('STRONG');
  });

  it('shows consolidation progress and lets you skip to the unconsolidated preview', async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = stubApi({
      consolidate: (init) => {
        signal = init.signal ?? undefined;
        return new Promise(() => {}); // never finishes
      },
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect(await screen.findByText(/Consolidating drafts with Claude/)).toBeTruthy();
    expect(document.querySelector('[data-fox="carry"]')).not.toBeNull();
    expect(screen.getByText(/\ds/)).toBeTruthy(); // elapsed time

    await user.click(screen.getByRole('button', { name: 'Skip: use unconsolidated preview' }));

    expect((await comment('src/app.ts:2')).textContent).toContain('why uppercse');
    expect(signal?.aborted).toBe(true); // stops the agent on the server
    expect(callsTo(fetchMock, '/api/sessions/1/post-preview', 'GET')).toHaveLength(1);
  });

  it('opens without focus on Skip, so a second Enter does not skip the consolidation', async () => {
    const fetchMock = stubApi({ consolidate: () => new Promise(() => {}) }); // never finishes
    const user = userEvent.setup();
    renderPostReview();
    screen.getByRole('button', { name: 'Post review…' }).focus();

    await user.keyboard('{Enter}');
    const skip = await screen.findByRole('button', { name: 'Skip: use unconsolidated preview' });
    expect(document.activeElement).not.toBe(skip);

    await user.keyboard('{Enter}');
    expect(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')).toHaveLength(1);
    expect(callsTo(fetchMock, '/api/sessions/1/post-preview', 'GET')).toEqual([]);
  });

  it("says plainly that Claude couldn't tidy the review, with the raw error folded away", async () => {
    let attempts = 0;
    const fetchMock = stubApi({
      consolidate: async () => {
        attempts++;
        return Response.json(
          { error: 'Consolidation failed: claude exited with code 1' },
          { status: 502 },
        );
      },
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const failure = await screen.findByRole('alert');
    const details = failure.querySelector('details');
    if (!details) throw new Error('expected the raw error in a details element');
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('Details');
    expect(details.textContent).toContain('Consolidation failed: claude exited with code 1');
    const visible = failure.textContent.replace(details.textContent, '');
    expect(visible).toContain(
      "Claude couldn't tidy the review. You can post your comments as written.",
    );
    expect(visible).not.toMatch(/Consolidation failed|exited/);
    expect(within(failure).getByRole('button', { name: 'Cancel' })).toBeTruthy();

    await user.click(within(failure).getByRole('button', { name: 'Try again' }));
    await screen.findByRole('alert');
    expect(attempts).toBe(2);

    await user.click(screen.getByRole('button', { name: 'Continue without Claude' }));
    expect((await comment('src/app.ts:2')).textContent).toContain('why uppercse');
    await user.type(commentBox('src/app.ts:2'), ' Edited');
    await user.click(postButton());

    await within(dialog()).findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toMatchObject({
      comments: [
        { path: 'src/app.ts', line: 2, body: expect.stringMatching(/ Edited$/) as unknown },
      ],
    });
  });

  it('requires an explicit "post another review" once a review was posted for this session', async () => {
    const fetchMock = stubApi({ previous: [posted] });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect(await screen.findByText(/A review was already posted for this session/)).toBeTruthy();
    expect(postButton().disabled).toBe(true);

    await user.click(screen.getByLabelText('Post another review'));
    await user.click(postButton());

    await screen.findByText(/Review posted/);
    expect(sentJson(postCalls(fetchMock)[0])).toHaveProperty('another', true);
  });

  it('follows the reviewers live: no posting while any is still running', async () => {
    stubApi();
    const emit = stubEvents();
    const user = userEvent.setup();
    renderPostReview();

    emit('runs', [run('working')]);
    expect(screen.getByText(/The review is still running/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Post review…' }).disabled).toBe(
      true,
    );

    emit('run', run('done'));
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');

    emit('run', run('working')); // a retry started after the preview opened
    expect(within(dialog()).getByText(/The review is still running/)).toBeTruthy();
    expect(postButton().disabled).toBe(true);

    emit('run', run('error'));
    expect(within(dialog()).queryByText(/The review is still running/)).toBeNull();
    expect(postButton().disabled).toBe(false);
  });

  it('opens and posts while only the Cartographer is working', async () => {
    const fetchMock = stubApi();
    const emit = stubEvents();
    const user = userEvent.setup();
    renderPostReview();

    emit('runs', [run('working', 'cartographer')]);
    expect(screen.queryByText(/still running/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');
    expect(within(dialog()).queryByText(/still running/)).toBeNull();
    await user.click(postButton());

    expect(await within(dialog()).findByText(/Review posted/)).toBeTruthy();
    expect(postCalls(fetchMock)).toHaveLength(1);
  });

  it('is blocked, and says why, while only the follow-up agent is working', () => {
    stubApi();
    const emit = stubEvents();
    renderPostReview();

    emit('runs', [run('working', 'follow-up')]);

    expect(
      screen.getByText('The review is still running. Wait for it to finish before posting.'),
    ).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Post review…' }).disabled).toBe(
      true,
    );
  });

  it('brings the left-out line up to date when a reviewer run finishes while the preview is open', async () => {
    const fetchMock = stubApi({
      postPreview: fourUndecidedPreview,
    });
    const emit = stubEvents();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.type(await screen.findByLabelText('Review summary'), ' edited');

    emit('run', run('working'));
    emit('run', run('done'));

    expect((await screen.findByText(/won't be posted/)).textContent).toBe(fourUndecidedLine);
    expect(screen.getByLabelText<HTMLTextAreaElement>('Review summary').value).toBe(
      '**Comments outside the diff** edited',
    );
    expect(callsTo(fetchMock, '/api/sessions/1/post-preview', 'GET')).toHaveLength(1);
  });

  it('keeps the old left-out line when bringing it up to date fails', async () => {
    const fetchMock = stubApi({
      postPreview: async () => Response.json({ error: 'Boom' }, { status: 500 }),
    });
    const emit = stubEvents();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');

    emit('run', run('working'));
    emit('run', run('done'));

    await vi.waitFor(() =>
      expect(callsTo(fetchMock, '/api/sessions/1/post-preview', 'GET')).toHaveLength(1),
    );
    expect(screen.queryByText(/won't be posted/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Review summary')).toBeTruthy();
  });

  it('leaves the left-out line alone when a reviewer run finishes while the review is posting', async () => {
    let fail!: () => void;
    const fetchMock = stubApi({
      consolidate: async () => Response.json({ ...preview, leftOut: twoUndecided }),
      postPreview: fourUndecidedPreview,
      post: () =>
        new Promise((resolve) => {
          fail = () => resolve(Response.json({ error: 'Bad gateway' }, { status: 502 }));
        }),
    });
    const emit = stubEvents();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.click(await screen.findByRole('button', { name: 'Post review' }));
    await screen.findByText('Posting review to GitHub');

    emit('run', run('working'));
    emit('run', run('done'));
    fail();

    await screen.findByRole('alert');
    expect(screen.getByLabelText('Review summary')).toBeTruthy();
    expect(screen.getByText(/won't be posted/).textContent).toBe(twoUndecidedLine);
    expect(callsTo(fetchMock, '/api/sessions/1/post-preview', 'GET')).toHaveLength(0);
  });

  it('brings the left-out line up to date when the kept preview is opened again', async () => {
    const fetchMock = stubApi({
      postPreview: fourUndecidedPreview,
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.type(await screen.findByLabelText('Review summary'), ' edited');
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect((await screen.findByText(/won't be posted/)).textContent).toBe(fourUndecidedLine);
    expect(screen.getByLabelText<HTMLTextAreaElement>('Review summary').value).toBe(
      '**Comments outside the diff** edited',
    );
    expect(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')).toHaveLength(1);
    expect(callsTo(fetchMock, '/api/sessions/1/post-preview', 'GET')).toHaveLength(1);
  });

  it('shows progress while posting and a clear error when GitHub rejects it, keeping the edits', async () => {
    let fail!: () => void;
    const fetchMock = stubApi({
      post: () =>
        new Promise((resolve) => {
          fail = () =>
            resolve(
              Response.json(
                {
                  error:
                    'GitHub rejected the review: Unprocessable Entity: Review Can not approve your own pull request',
                },
                { status: 502 },
              ),
            );
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await user.type(await screen.findByLabelText('Review summary'), ' edited');
    await user.click(screen.getByLabelText('Request changes'));
    await user.type(commentBox('src/app.ts:2'), ' Really?');

    await user.click(postButton());
    expect(await screen.findByText('Posting review to GitHub')).toBeTruthy();
    expect(document.querySelector('[data-fox="carry"]')).not.toBeNull();
    expect(postButton().disabled).toBe(true);
    expect(
      screen
        .getAllByRole<HTMLTextAreaElement>('textbox', { name: /^Comment on/ })
        .map((t) => t.disabled),
    ).toEqual([true, true]);

    fail();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Posting failed: GitHub rejected the review: Unprocessable Entity: Review Can not approve your own pull request',
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>('Review summary').value).toBe(
      '**Comments outside the diff** edited',
    );
    expect(postButton().disabled).toBe(false);
    // still in the modal, with the event that was chosen
    expect(dialog().open).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Request changes').checked).toBe(true);
    expect(commentBox('src/app.ts:2').value).toBe('Why uppercase? Really?');

    await user.click(postButton());
    expect(sentJson(postCalls(fetchMock)[1])).toMatchObject({
      comments: [{ body: 'Why uppercase? Really?' }, { body: 'Extract this' }],
    });
  });

  it('keeps the posting status, then the error, pinned with the buttons', async () => {
    loadStyles();
    let fail!: () => void;
    stubApi({
      post: () =>
        new Promise((resolve) => {
          fail = () => resolve(Response.json({ error: 'Bad gateway' }, { status: 502 }));
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const post = await screen.findByRole('button', { name: 'Post review' });
    const form = screen.getByRole('form', { name: 'Review preview' });
    const pinned = [...form.children].find((el) => getComputedStyle(el).position === 'sticky');
    expect(pinned?.contains(post)).toBe(true);
    expect(pinned?.contains(screen.getByRole('button', { name: 'Cancel' }))).toBe(true);

    await user.click(post);
    expect(pinned?.contains(await screen.findByText('Posting review to GitHub'))).toBe(true);

    fail();
    expect(pinned?.contains(await screen.findByRole('alert'))).toBe(true);
  });

  it('opens the posting flow in a modal, with the summary and each comment editable and the comments grouped by file', async () => {
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    expect(dialog().open).toBe(true);
    const form = await screen.findByRole('form', { name: 'Review preview' });
    expect(dialog().contains(form)).toBe(true); // not in the drafts panel footer
    const file = within(dialog()).getByRole('region', { name: 'src/app.ts' });
    expect(
      within(file)
        .getAllByRole('article')
        .map((a) => a.getAttribute('aria-label')),
    ).toEqual(['Comment on src/app.ts:2', 'Comment on src/app.ts:4–6']);
    expect(within(dialog()).getAllByRole('textbox')).toEqual([
      screen.getByLabelText('Review summary'),
      commentBox('src/app.ts:2'),
      commentBox('src/app.ts:4–6'),
    ]);
  });

  it('lays the preview form out as one full-width column', async () => {
    loadStyles();
    stubApi();
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));

    const style = getComputedStyle(await screen.findByRole('form', { name: 'Review preview' }));
    expect(style.flexDirection).toBe('column');
    expect(style.flexWrap).toBe('nowrap');
    expect(style.alignItems).toBe('stretch');
  });

  it('closes on Escape during the first consolidation, stopping it, and consolidates again on reopening', async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = stubApi({
      consolidate: (init) => {
        signal = init.signal ?? undefined;
        return new Promise(() => {});
      },
    });
    const user = userEvent.setup();
    renderPostReview();

    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByText(/Consolidating drafts with Claude/);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(signal?.aborted).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    expect(await screen.findByText(/Consolidating drafts with Claude/)).toBeTruthy();
    expect(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')).toHaveLength(2);
    expect(postCalls(fetchMock)).toEqual([]);
  });

  it('shows the posted review, then the footer says posted with its link', async () => {
    stubApi();
    const reloadDrafts = vi.fn();
    const user = userEvent.setup();
    renderPostReview(reloadDrafts);
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');

    await user.click(postButton());

    expect(await within(dialog()).findByText(/Review posted/)).toBeTruthy();
    expect(reloadDrafts).toHaveBeenCalledTimes(1);
    await user.click(within(dialog()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const status = screen.getByRole('status');
    expect(status.textContent).toMatch(/^Posted ✓/);
    expect(within(status).getByRole('link', { name: 'View on GitHub' }).getAttribute('href')).toBe(
      posted.url,
    );
  });

  it('says a review was posted before anything is clicked', async () => {
    stubApi({ previous: [posted] });
    renderPostReview();

    const status = await screen.findByRole('status');
    expect(status.textContent).toMatch(/^Posted ✓/);
    expect(within(status).getByRole('link').getAttribute('href')).toBe(posted.url);
  });

  it('stays open on Escape while the review is posting, so its outcome is shown', async () => {
    let fail!: () => void;
    stubApi({
      post: () =>
        new Promise((resolve) => {
          fail = () =>
            resolve(Response.json({ error: 'GitHub rejected the review: Nope' }, { status: 502 }));
        }),
    });
    const user = userEvent.setup();
    renderPostReview();
    await user.click(screen.getByRole('button', { name: 'Post review…' }));
    await screen.findByLabelText('Review summary');
    await user.click(postButton());
    await screen.findByText('Posting review to GitHub');

    await user.keyboard('{Escape}');
    expect(dialog().open).toBe(true);

    fail();
    expect((await within(dialog()).findByRole('alert')).textContent).toBe(
      'Posting failed: GitHub rejected the review: Nope',
    );
  });

  it('links the latest of the reviews posted before', async () => {
    const older = { ...posted, id: 0, url: 'https://github.com/acme/widgets/pull/7#r-9000' };
    stubApi({ previous: [older, posted] });
    renderPostReview();

    const status = await screen.findByRole('status');
    expect(within(status).getByRole('link').getAttribute('href')).toBe(posted.url);
  });

  describe('closed by the browser while the review is posting', () => {
    function postingThenClosed(result: () => Response, more: ApiOpts = {}) {
      let settle!: () => void;
      stubApi({
        ...more,
        post: () => new Promise((resolve) => (settle = () => resolve(result()))),
      });
      const user = userEvent.setup();
      const reloadDrafts = vi.fn();
      renderPostReview(reloadDrafts);
      return {
        reloadDrafts,
        async start() {
          await user.click(screen.getByRole('button', { name: 'Post review…' }));
          await user.type(await screen.findByLabelText('Review summary'), ' edited');
          await user.click(screen.getByLabelText('Request changes'));
          await user.type(commentBox('src/app.ts:2'), '!');
          await user.click(postButton());
          await screen.findByText('Posting review to GitHub');
          act(() => dialog().close());
          settle();
        },
      };
    }

    it('opens again with the error, the summary and the event when the post fails', async () => {
      const flow = postingThenClosed(() =>
        Response.json({ error: 'GitHub rejected the review: Nope' }, { status: 502 }),
      );
      await flow.start();

      const modal = await screen.findByRole<HTMLDialogElement>('dialog', { name: 'Post review' });
      expect(modal.open).toBe(true);
      expect(within(modal).getByRole('alert').textContent).toBe(
        'Posting failed: GitHub rejected the review: Nope',
      );
      expect(screen.getByLabelText<HTMLTextAreaElement>('Review summary').value).toBe(
        '**Comments outside the diff** edited',
      );
      expect(screen.getByLabelText<HTMLInputElement>('Request changes').checked).toBe(true);
      expect(commentBox('src/app.ts:2').value).toBe('Why uppercase?!');
    });

    it('opens again with the left-out line when the post fails', async () => {
      const flow = postingThenClosed(
        () => Response.json({ error: 'GitHub rejected the review: Nope' }, { status: 502 }),
        {
          consolidate: async () => Response.json({ ...preview, leftOut: twoUndecided }),
        },
      );
      await flow.start();

      const modal = await screen.findByRole<HTMLDialogElement>('dialog', { name: 'Post review' });
      await within(modal).findByRole('alert');
      const line = within(modal).getByText(twoUndecidedLine);
      expect(line.getAttribute('role')).toBe('status');
    });

    it('stays closed when the post goes through, and the footer links it', async () => {
      const flow = postingThenClosed(() => Response.json(posted));
      await flow.start();

      await vi.waitFor(() => expect(flow.reloadDrafts).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('status').textContent).toMatch(/^Posted ✓/);
    });
  });

  describe('asks first when drafts going in the review have edits you have not saved (#169)', () => {
    function HoldEdit({ draft }: { draft: Draft }) {
      const { keep } = useDraftEdit(draft);
      return (
        <>
          <button onClick={() => keep({ title: 'Typed', rest: 'not saved' })}>
            hold edit {draft.id}
          </button>
          <button onClick={() => keep(null)}>clear edit {draft.id}</button>
        </>
      );
    }

    async function openWithHeldEdits(drafts: Draft[], held: Draft[]) {
      const fetchMock = stubApi();
      const user = userEvent.setup();
      render(
        <>
          <PostReview sessionId={1} headSha="h" drafts={drafts} reloadDrafts={() => {}} />
          {held.map((d) => (
            <HoldEdit key={d.id} draft={d} />
          ))}
        </>,
        { wrapper: SessionProviders },
      );
      for (const d of held)
        await user.click(screen.getByRole('button', { name: `hold edit ${d.id}` }));
      await user.click(screen.getByRole('button', { name: 'Post review…' }));
      return { fetchMock, user };
    }

    const accepted = aDraft({ id: 1, state: 'accepted' });
    const acceptedFollowUp = aDraft({
      id: 2,
      state: 'accepted',
      stale: true,
      followUp: { threadNodeId: 'PRRT_1', commentId: '102' },
    });
    const ONE =
      "1 draft going in the review has an edit you haven't saved. The review uses its saved text.";
    const question = (name = ONE) => screen.queryByRole('group', { name });
    const built = (f: ReturnType<typeof stubApi>) => [
      ...callsTo(f, '/api/sessions/1/consolidated-preview'),
      ...callsTo(f, '/api/sessions/1/post-preview'),
    ];

    it('asks in the page while an accepted draft has an unsaved edit; Keep editing closes the question and builds nothing', async () => {
      const { fetchMock, user } = await openWithHeldEdits([accepted], [accepted]);
      expect(question()).not.toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Keep editing' }));

      expect(question()).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(built(fetchMock)).toEqual([]);
    });

    it('Post review anyway builds the review as it would with nothing held', async () => {
      const { fetchMock, user } = await openWithHeldEdits([accepted], [accepted]);

      await user.click(screen.getByRole('button', { name: 'Post review anyway' }));

      await comment('src/app.ts:2');
      expect(question()).toBeNull();
      expect(callsTo(fetchMock, '/api/sessions/1/consolidated-preview')).toHaveLength(1);
    });

    it('the question goes away when the edit is saved or thrown away while it is open', async () => {
      const { user } = await openWithHeldEdits([accepted], [accepted]);
      expect(question()).not.toBeNull();

      await user.click(screen.getByRole('button', { name: 'clear edit 1' }));

      expect(screen.queryByText(/haven't saved/)).toBeNull();
    });

    it.each([
      ['an edit is held only on a suggested draft', [aDraft({ id: 3, state: 'suggested' })]],
      [
        'an edit is held only on a stale accepted draft',
        [aDraft({ id: 4, state: 'accepted', stale: true })],
      ],
      ['no edit is held', []],
    ])('opens the preview without asking when %s', async (_, held) => {
      await openWithHeldEdits([accepted, ...held], held);

      await comment('src/app.ts:2');
      expect(screen.queryByText(/haven't saved/)).toBeNull();
    });

    it('counts the drafts with unsaved edits', async () => {
      await openWithHeldEdits([accepted, acceptedFollowUp], [accepted, acceptedFollowUp]);

      expect(
        question(
          "2 drafts going in the review have edits you haven't saved. The review uses their saved text.",
        ),
      ).not.toBeNull();
    });
  });
});
