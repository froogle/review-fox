import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ChatTurn, parseApiJson } from '../api';
import { SessionView } from '../session/SessionView';
import { aChangedFile, aDraft, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { streamed } from '../testing/streamed';

vi.mock('../code/DiffEditor', () => {
  const Fake = () => <div data-testid="editor" />;
  return { DiffEditor: Fake, CodeEditor: Fake };
});

const scrolled = vi.fn();
const session = aSession();
const FILE = 'src/app.ts';

const drafts = [
  aDraft({ id: 1, file: FILE, line: 10, endLine: 12, body: '**Open redirect**\n\nBody.' }),
  aDraft({ id: 2, file: FILE, line: 40, endLine: 40, body: '**Missing rate limit**\n\nBody.' }),
];

const turn = (role: ChatTurn['role'], text: string): ChatTurn => ({
  role,
  text,
  headSha: session.headSha,
  createdAt: '2026-11-30T10:00:00.000Z',
});

const sentMessage = (init: RequestInit): string =>
  typeof init.body === 'string' ? parseApiJson<{ message: string }>(init.body).message : '';

const chatUrl = (id: number) => `/api/sessions/1/drafts/${id}/chat`;

type Answer = ReturnType<typeof streamed>;
const asked = new Map<Answer, ChatTurn[]>();

function replyAndStore(s: Answer, text: string) {
  const thread = asked.get(s);
  if (!thread) throw new Error('that answer was never asked for');
  thread.push(turn('assistant', text));
  s.push({ answer: text });
  s.end();
}

function stubApi(threads: Record<number, ChatTurn[]>, ...answers: Answer[]) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const chat = /^\/api\/sessions\/1\/drafts\/(\d+)\/chat$/.exec(url);
    const id = Number(chat?.[1]);
    const thread = threads[id] ?? [];
    threads[id] = thread;
    if (chat && init?.method === 'POST') {
      const next = answers.shift();
      if (!next) throw new Error('no answer left');
      asked.set(next, thread);
      thread.push(turn('user', sentMessage(init)));
      return next.response;
    }
    if (chat) return Response.json({ turns: [...thread], headSha: session.headSha });
    if (url === '/api/sessions/1/drafts') return Response.json(drafts);
    if (url === '/api/sessions/1/files')
      return Response.json([
        aChangedFile({
          path: FILE,
          hunks: [{ oldStart: 1, oldLines: 50, newStart: 1, newLines: 50 }],
        }),
      ]);
    if (url.startsWith('/api/sessions/1/diff?path='))
      return Response.json({
        path: FILE,
        oldPath: null,
        base: 'old\n',
        head: 'new\n',
        binary: false,
      });
    if (url === '/api/sessions/1/review-threads')
      return Response.json({ threads: [], toAnswer: [], error: null });
    if (url === '/api/sessions/1/diagram') return Response.json(null);
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  scrolled.mockClear();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this);
  };
});

async function show() {
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );
  for (const es of FakeEventSource.instances) es.emit('runs', [aRun({ id: 5, status: 'done' })]);
  await within(queue()).findByText('Open redirect');
}

const queue = () => screen.getByRole('list', { name: 'Draft queue' });
function card(title: string) {
  const li = within(queue()).getByText(title).closest<HTMLElement>('li');
  if (!li) throw new Error(`"${title}" is not in a card`);
  return li;
}
const segment = (title: string, name: string) =>
  within(within(card(title)).getByRole('group', { name: 'Show under the draft' })).getByRole(
    'button',
    { name },
  );
const toggleChat = (title: string) => userEvent.click(segment(title, 'Chat'));
const thread = (title: string) => screen.queryByRole('list', { name: `Chat about ${title}` });
const ask = async (title: string, text: string) => {
  await userEvent.type(screen.getByRole('textbox', { name: `Ask about ${title}` }), text);
  await userEvent.click(screen.getByRole('button', { name: 'Send' }));
};
const currentCard = () => document.querySelector('[aria-current]');

describe('a draft card’s Chat (#67)', () => {
  it("opens the draft's stored thread under its card", async () => {
    const fetchMock = stubApi({ 1: [turn('user', 'Is this needed?'), turn('assistant', 'Yes.')] });
    await show();
    await toggleChat('Open redirect');

    expect(segment('Open redirect', 'Chat').getAttribute('aria-pressed')).toBe('true');
    const shown = await within(card('Open redirect')).findByRole('list', {
      name: 'Chat about Open redirect',
    });
    expect(await within(shown).findByText('Yes.')).toBeTruthy();
    expect(within(shown).getByText('Is this needed?')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => u === chatUrl(1))).toBe(true);
  });

  it('sends a question to the draft and shows the answer', async () => {
    const s = streamed();
    const fetchMock = stubApi({}, s);
    await show();
    await toggleChat('Open redirect');
    await ask('Open redirect', 'What breaks if I ignore it?');

    const posts = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts.map(([u, init]) => [u, init?.body])).toEqual([
      [chatUrl(1), JSON.stringify({ message: 'What breaks if I ignore it?' })],
    ]);
    replyAndStore(s, 'Users get sent **anywhere**.');
    expect(await screen.findByText('anywhere')).toHaveProperty('tagName', 'STRONG');
  });

  it('closes on a second Chat and keeps the thread for reopening', async () => {
    const s = streamed();
    stubApi({}, s);
    await show();
    await toggleChat('Open redirect');
    await ask('Open redirect', 'Simpler fix?');
    replyAndStore(s, 'Check the host.');
    await screen.findByText('Check the host.');

    await toggleChat('Open redirect');
    expect(thread('Open redirect')).toBeNull();
    expect(segment('Open redirect', 'Chat').getAttribute('aria-pressed')).toBe('false');

    await toggleChat('Open redirect');
    const shown = await screen.findByRole('list', { name: 'Chat about Open redirect' });
    expect(within(shown).getByText('Simpler fix?')).toBeTruthy();
    expect(within(shown).getByText('Check the host.')).toBeTruthy();
  });

  it("shows another draft's own thread", async () => {
    stubApi({ 1: [turn('user', 'About redirects')], 2: [turn('user', 'About rate limits')] });
    await show();
    await toggleChat('Open redirect');
    await screen.findByText('About redirects');

    await toggleChat('Missing rate limit');
    const shown = await within(card('Missing rate limit')).findByRole('list', {
      name: 'Chat about Missing rate limit',
    });
    expect(await within(shown).findByText('About rate limits')).toBeTruthy();
    expect(within(shown).queryByText('About redirects')).toBeNull();
  });

  it('gives way to Code or Diagram', async () => {
    stubApi({});
    await show();
    await toggleChat('Open redirect');
    await screen.findByRole('list', { name: 'Chat about Open redirect' });

    await userEvent.click(segment('Open redirect', 'Code'));
    expect(thread('Open redirect')).toBeNull();
    expect(segment('Open redirect', 'Chat').getAttribute('aria-pressed')).toBe('false');

    await toggleChat('Open redirect');
    await screen.findByRole('list', { name: 'Chat about Open redirect' });
    await userEvent.click(segment('Open redirect', 'Diagram'));
    expect(thread('Open redirect')).toBeNull();
  });

  it('keeps a question running while its chat is closed, with the answer there on reopening', async () => {
    const s = streamed();
    stubApi({}, s);
    await show();
    await toggleChat('Open redirect');
    await ask('Open redirect', 'Still running?');

    await toggleChat('Open redirect');
    replyAndStore(s, 'Answered while closed.');

    await toggleChat('Open redirect');
    const shown = await screen.findByRole('list', { name: 'Chat about Open redirect' });
    expect(await within(shown).findByText('Answered while closed.')).toBeTruthy();
    expect(within(shown).getByText('Still running?')).toBeTruthy();
  });

  it('never scrolls, changes the current draft or moves focus when opening, sending or closing', async () => {
    const s = streamed();
    stubApi({}, s);
    await show();
    const before = currentCard();
    scrolled.mockClear();

    segment('Open redirect', 'Chat').focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('list', { name: 'Chat about Open redirect' });
    expect(document.activeElement).toBe(segment('Open redirect', 'Chat'));

    await ask('Open redirect', 'Anything?');
    replyAndStore(s, 'Nothing.');
    await screen.findByText('Nothing.');

    segment('Open redirect', 'Chat').focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(thread('Open redirect')).toBeNull());
    expect(document.activeElement).toBe(segment('Open redirect', 'Chat'));

    expect(scrolled).not.toHaveBeenCalled();
    expect(currentCard()).toBe(before);
  });

  it('never asks the server to change the draft', async () => {
    const s = streamed();
    const fetchMock = stubApi({}, s);
    await show();
    await toggleChat('Open redirect');
    await ask('Open redirect', 'Should I accept it?');
    replyAndStore(s, 'Up to you.');
    await screen.findByText('Up to you.');
    await toggleChat('Open redirect');

    const writes = fetchMock.mock.calls
      .filter(([, init]) => (init?.method ?? 'GET') !== 'GET')
      .map(([u, init]) => `${init?.method} ${u}`);
    expect(writes).toEqual([`POST ${chatUrl(1)}`]);
  });
});
