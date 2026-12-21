import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import type { LineRange } from '../api';
import { unloadBlocked } from '../testing/beforeUnload';
import { aChangedFile, aDraft, aSession, aThread } from '../testing/builders';
import type * as MarkdownModule from '../ui/Markdown';
import { SessionView } from './SessionView';

const diagram = vi.hoisted(() => ({ renders: 0 }));
const bodies = vi.hoisted(() => new Map<string, number>());

vi.mock('../ui/Markdown', async (original) => {
  const actual = await original<typeof MarkdownModule>();
  return {
    ...actual,
    Markdown: (p: Parameters<typeof actual.Markdown>[0]) => {
      bodies.set(p.children, (bodies.get(p.children) ?? 0) + 1);
      return <actual.Markdown {...p} />;
    },
  };
});

vi.mock('../diagram/SystemDiagram', () => ({
  SystemDiagram: () => {
    diagram.renders++;
    return <div data-testid="system-diagram" />;
  },
}));

vi.mock('../code/DiffEditor', () => ({
  DiffEditor: (p: { onSelectLines?: (r: LineRange) => void }) => (
    <button onClick={() => p.onSelectLines?.({ line: 3, endLine: 5 })}>
      select head lines 3-5
    </button>
  ),
}));

const thread = aThread();

function stubApi(drafts = [aDraft({ body: 'note', state: 'accepted', origin: 'user' })]) {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/sessions/1/files') return Response.json([aChangedFile()]);
    if (url.startsWith('/api/sessions/1/diff?path='))
      return Response.json({
        path: 'src/app.ts',
        oldPath: null,
        base: 'a\n',
        head: 'b\n',
        binary: false,
      });
    if (url === '/api/sessions/1/drafts') return Response.json(drafts);
    if (url === '/api/sessions/1/review-threads')
      return Response.json({ threads: [thread], toAnswer: [thread], error: null });
    return new Response('not found', { status: 404 });
  });
}

const thirtyCharacters = 'abcdefghij'.repeat(3);

async function typeWithoutRedrawingTheMap(box: HTMLElement) {
  expect(unloadBlocked()).toBe(false);
  const before = diagram.renders;
  await userEvent.type(box, thirtyCharacters);
  expect(unloadBlocked()).toBe(true);
  expect(diagram.renders).toBe(before);
}

it('typing in a comment form, a draft edit or a reply box does not redraw the map', async () => {
  stubApi();
  render(
    <SessionView
      session={aSession()}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

  await userEvent.click(screen.getByRole('button', { name: 'Diagram' }));
  expect(screen.getByTestId('system-diagram')).toBeTruthy();
  const files = await screen.findByRole('list', { name: 'Changed files' });
  await userEvent.click(within(files).getByRole('button', { name: /src\/app\.ts/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'select head lines 3-5' }));
  const comment = screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–5' });
  await typeWithoutRedrawingTheMap(comment);
  await userEvent.clear(comment);

  await userEvent.click(screen.getByRole('button', { name: /Back to diagram/ }));
  await userEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
  const queue = await screen.findByRole('list', { name: 'Draft queue' });
  await userEvent.click(await within(queue).findByRole('button', { name: 'Edit' }));
  const edit = within(queue).getByRole('textbox', { name: 'Edit draft' });
  await typeWithoutRedrawingTheMap(edit);
  await userEvent.click(within(queue).getByRole('button', { name: 'Cancel' }));
  await userEvent.click(within(queue).getByRole('button', { name: 'Throw away edits' }));

  await userEvent.click(screen.getByRole('tab', { name: /^Follow-ups/ }));
  await typeWithoutRedrawingTheMap(screen.getByRole('textbox', { name: 'Your reply' }));
});

it("typing in one draft's edit does not redraw another draft's text", async () => {
  stubApi([
    aDraft({ id: 1, body: 'note', state: 'accepted', origin: 'user' }),
    aDraft({ id: 2, body: 'other note', state: 'accepted', origin: 'user' }),
  ]);
  render(
    <SessionView
      session={aSession()}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );
  await screen.findByText('other note');
  const [first] = screen.getAllByRole('button', { name: 'Edit' });
  await userEvent.click(first ?? document.body);
  const before = bodies.get('other note');

  await userEvent.type(screen.getByRole('textbox', { name: 'Edit draft' }), thirtyCharacters);

  expect(unloadBlocked()).toBe(true);
  expect(bodies.get('other note')).toBe(before);
});
