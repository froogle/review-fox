import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ChangedFile, type Diagram, type Draft, type LineRange, parseApiJson } from '../api';
import { layoutDiagram } from '../diagram/layout/diagramLayout';
import { SessionView } from '../session/SessionView';
import type { Reveal } from '../sessionState/reviewFocus';
import { unloadBlocked } from '../testing/beforeUnload';
import { aChangedFile, aChangedFileAt, aDraft, aRun, aSession } from '../testing/builders';
import { FakeEventSource } from '../testing/fakeEventSource';
import { FakeGeometry } from '../testing/fakeGeometry';
import { callsTo, sentJson } from '../testing/fetchCalls';
import { LeaveQuestion } from '../ui/LeaveQuestion';

const LINE = 20;
let geometry: FakeGeometry;

vi.mock('./DiffEditor', async () => {
  const { useLayoutEffect } = await import('react');
  const { useReviewFocus } = await import('../sessionState/reviewFocus');
  const Fake = (p: {
    path: string;
    reveal: Reveal | null;
    currentDraftId?: number | null;
    onGeometry?: (g: FakeGeometry | null) => void;
    onSelectDraft?: (id: number) => void;
    onSelectLines?: (r: LineRange) => void;
    drafts: Draft[];
  }) => {
    useLayoutEffect(() => {
      p.onGeometry?.(geometry);
      return () => p.onGeometry?.(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- like the real editor, hands up its geometry once on mount
    }, []);
    const focus = useReviewFocus();
    const reopen = focus.reopen?.path === p.path ? focus.reopen.range : null;
    const follow = (file: string, line: number) =>
      focus
        .explainJump(() => ({
          path: p.path,
          range: { line: 10, endLine: 12 },
          selection: { startLineNumber: 10, startColumn: 1, endLineNumber: 12, endColumn: 4 },
          scroll: { line: 5, offset: 0 },
        }))
        .jumpTo(file, line);
    return (
      <div
        className="monaco-editor"
        data-testid="editor"
        data-path={p.path}
        data-reveal={p.reveal?.line ?? ''}
        data-current={p.currentDraftId ?? ''}
        data-reopen={reopen ? `${reopen.line}-${reopen.endLine}` : ''}
      >
        <button onClick={() => follow('README.md', 5)}>Follow to README.md:5</button>
        <button onClick={() => follow(p.path, 40)}>Follow within the file</button>
        <button onClick={() => p.onSelectLines?.({ line: 3, endLine: 5 })}>
          select head lines 3-5
        </button>
        {p.drafts.map((d) => (
          <button key={d.id} onClick={() => p.onSelectDraft?.(d.id)}>
            line {d.line}
          </button>
        ))}
      </div>
    );
  };
  return { DiffEditor: Fake, CodeEditor: Fake };
});

const loadLazyCode = () =>
  Promise.all([import('../diagram/DiagramCanvas'), layoutDiagram(graph), import('./DiffEditor')]);
beforeAll(loadLazyCode);

const scrolled = vi.fn();
beforeAll(() => {
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this);
  };
});

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  scrolled.mockClear();
  geometry = new FakeGeometry(100, LINE);
});

const session = aSession();

const changed = (path: string) =>
  aChangedFile({ path, hunks: [{ oldStart: 1, oldLines: 50, newStart: 1, newLines: 50 }] });
const files = [changed('src/app.ts'), changed('src/routes.ts')];

const graph: Diagram = {
  layers: [{ id: 'controller', label: 'Controllers' }],
  groups: [],
  nodes: [
    {
      id: 'app',
      label: 'App routes',
      kind: 'controller',
      layer: 'controller',
      files: ['src/app.ts', 'src/routes.ts'],
      changed: true,
    },
  ],
  edges: [],
};

const finding = (id: number, file: string, line: number, title: string) => ({
  id,
  severity: 'major' as const,
  file,
  line,
  endLine: null,
  title,
  body: 'Body.',
  suggestedFix: null,
});
const security = aRun({
  id: 5,
  status: 'done',
  verdict: 'blocker',
  finishedAt: '2026-11-28T12:01:00.000Z',
  findings: [
    finding(11, 'src/app.ts', 10, 'Open redirect'),
    finding(12, 'src/app.ts', 40, 'Missing rate limit'),
  ],
});
const cartographer = aRun({
  id: 4,
  agentKey: 'cartographer',
  name: 'Cartographer',
  status: 'done',
  verdict: 'clean',
  finishedAt: '2026-11-28T12:01:00.000Z',
});

const drafts = [
  aDraft({ id: 1, findingId: 11, line: 10, endLine: 12, body: '**Open redirect**\n\nBody.' }),
  aDraft({ id: 2, findingId: 12, line: 40, endLine: 40, body: '**Missing rate limit**\n\nBody.' }),
  aDraft({
    id: 3,
    origin: 'user',
    agentRunId: null,
    severity: null,
    agentKey: null,
    agentName: null,
    line: 11,
    endLine: 11,
    body: 'Rename this',
    state: 'accepted',
  }),
  // Off-diff, past the end of the file as shown: listed at the top of the margin.
  aDraft({
    id: 4,
    findingId: null,
    line: 500,
    endLine: 500,
    body: '**Gone line**\n\nBody.',
    onDiff: false,
  }),
  aDraft({ id: 5, file: 'src/routes.ts', line: 3, endLine: 3, body: '**In routes**\n\nBody.' }),
];

interface Shown {
  initial?: Draft[];
  changedFiles?: ChangedFile[];
  map?: Diagram;
}

function stubApi({ initial = drafts, changedFiles = files, map = graph }: Shown) {
  const stored = initial.map((d) => ({ ...d }));
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const patch = /^\/api\/sessions\/1\/drafts\/(\d+)$/.exec(url);
    if (patch && init?.method === 'PATCH') {
      const d = stored.find((x) => x.id === Number(patch[1]));
      if (!d || typeof init.body !== 'string') throw new Error(`unexpected PATCH ${url}`);
      Object.assign(d, JSON.parse(init.body));
      return Response.json(d);
    }
    if (url === '/api/sessions/1/files') return Response.json(changedFiles);
    if (url === '/api/sessions/1/diagram')
      return Response.json({
        runId: 4,
        createdAt: '2026-11-28T12:01:00.000Z',
        layout: { positions: {}, layers: {}, groups: {} },
        graph: map,
      });
    if (url.startsWith('/api/sessions/1/diff?path=')) {
      const [, encoded = ''] = url.split('=', 2);
      const path = decodeURIComponent(encoded);
      return Response.json({ path, oldPath: null, base: 'old\n', head: 'new\n', binary: false });
    }
    if (url.startsWith('/api/sessions/1/file?path='))
      return Response.json({ path: 'README.md', content: 'readme\n', binary: false });
    if (url === '/api/sessions/1/drafts' && init?.method === 'POST') {
      if (typeof init.body !== 'string') throw new TypeError('unexpected POST');
      const d = aDraft({ id: 100 + stored.length, ...parseApiJson<Partial<Draft>>(init.body) });
      stored.push(d);
      return Response.json(d);
    }
    if (url === '/api/sessions/1/drafts') return Response.json(stored);
    if (url === '/api/sessions/1/review-threads')
      return Response.json({ threads: [], toAnswer: [], error: null });
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const codeAt = vi.fn();
async function show(shown: Shown = {}) {
  codeAt.mockClear();
  const fetchMock = stubApi(shown);
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
      onCodeAt={codeAt}
    />,
  );
  for (const es of FakeEventSource.instances) es.emit('runs', [cartographer, security]);
  await within(queue()).findByText('Open redirect');
  return fetchMock;
}

async function showMap() {
  await userEvent.click(
    within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: 'Diagram' }),
  );
  await screen.findByText('App routes', {}, { timeout: 5000 });
}
const showList = () => userEvent.click(screen.getByRole('button', { name: /^Drafts/ }));
const goTo = (title: string, where: string) =>
  userEvent.click(within(queueCard(title)).getByRole('button', { name: `Go to ${where}` }));

const queue = () => screen.getByRole('list', { name: 'Draft queue' });
// The card (`li`, or the detail view's `article`) that holds `title` within `container`.
function cardIn(container: HTMLElement, title: string, selector = 'li') {
  const card = within(container).getByText(title).closest<HTMLElement>(selector);
  if (!card) throw new Error(`"${title}" is not in a ${selector}`);
  return card;
}
const queueCard = (title: string) => cardIn(queue(), title);
const editorEl = () => screen.findByTestId('editor');

describe('suppressed drafts (#22)', () => {
  it('leaves a suppressed finding off the diagram, the queue and the code margin', async () => {
    await show({
      initial: drafts.map((d) =>
        d.id === 2 ? { ...d, state: 'suppressed' as const, duplicateOfThreadId: '11' } : d,
      ),
    });
    expect(within(queue()).queryByText('Missing rate limit')).toBeNull();

    await showMap();
    fireEvent.click(screen.getByRole('button', { name: '1 finding: 1 major' }));
    const listed = within(
      screen.getByRole('list', { name: 'Findings in App routes' }),
    ).getAllByRole('listitem');
    expect(listed.map((li) => li.textContent).join('\n')).not.toContain('Missing rate limit');
    await enterCodeView();
    await editorEl();
    expect(within(margin()).queryByText('Missing rate limit')).toBeNull();
  }, 15_000);
});

describe('selection sync', () => {
  it('Go to code on a diagram finding makes its draft current: the code beside the map reveals it, and the list scrolls to it', async () => {
    await show();
    await showMap();

    fireEvent.click(screen.getByRole('button', { name: /findings/ }));
    const items = within(screen.getByRole('list', { name: 'Findings in App routes' })).getAllByRole(
      'listitem',
    );
    const item = items.find((li) => li.textContent.includes('Missing rate limit'));
    if (!item) throw new Error('no finding "Missing rate limit"');
    fireEvent.click(within(item).getByRole('button', { name: 'Go to code' }));

    const ed = await editorEl();
    expect(screen.getByRole('main').className).not.toContain('full');
    expect(ed.dataset['path']).toBe('src/app.ts');
    expect(ed.dataset['reveal']).toBe('40');
    expect(ed.dataset['current']).toBe('2');
    await showList();
    const card = queueCard('Missing rate limit');
    expect(card.getAttribute('aria-current')).toBe('true');
    expect(queueCard('Open redirect').getAttribute('aria-current')).toBeNull();
    expect(scrolled).toHaveBeenCalledWith(card);
  });

  it('clicking a draft card makes it current, and opens no code (#78)', async () => {
    await show();

    await userEvent.click(within(queueCard('In routes')).getByRole('heading'));

    expect(queueCard('In routes').getAttribute('aria-current')).toBe('true');
    expect(screen.queryByTestId('editor')).toBeNull();
  });

  it('clicking a draft’s line in the code makes it current in the list', async () => {
    await show();
    await goTo('Open redirect', 'src/app.ts:10–12');
    await editorEl();

    await userEvent.click(screen.getByRole('button', { name: 'line 40' }));
    expect((await editorEl()).dataset['current']).toBe('2');

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    await screen.findByRole('list', { name: 'Draft queue' });
    expect(queueCard('Missing rate limit').getAttribute('aria-current')).toBe('true');
    expect(scrolled).toHaveBeenLastCalledWith(queueCard('Missing rate limit'));
  });
});

const margin = () => screen.getByRole('list', { name: 'Drafts by line' });
const marginCard = (title: string) => cardIn(margin(), title);
const offset = (el: HTMLElement) => {
  const translate = /translateY\((-?[\d.]+)px\)/.exec(el.style.transform);
  if (!translate) throw new Error(`card is not translated: ${el.style.transform}`);
  return Number(translate[1]);
};
const enterCodeView = () => userEvent.click(screen.getByRole('button', { name: 'Code view' }));

describe('full-screen code view', () => {
  it('opens from the header: the code takes the main area over the list; the lit button stays put and Back closes it', async () => {
    await show();

    await enterCodeView();

    expect(screen.getByRole('button', { name: 'Code view' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(screen.getByRole('main').className).toContain('full');
    expect((await editorEl()).dataset['path']).toBe('src/app.ts');
    expect(screen.queryByRole('separator', { name: 'Resize code view' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Drafts' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Code beside the diagram' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Code view' }));
    expect(screen.getByRole('main').className).toContain('full');

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    expect(screen.getByRole('main').className).not.toContain('full');
    expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull();
    expect(screen.getByRole('region', { name: 'Drafts' })).toBeTruthy();
  });

  it('with the map showing, leaving the code view goes back to the code beside the map', async () => {
    await show();
    await showMap();

    await enterCodeView();
    await userEvent.click(screen.getByRole('button', { name: 'Code beside the diagram' }));

    expect(screen.getByRole('main').className).not.toContain('full');
    expect(screen.getByRole('region', { name: /^Code of / })).toBeTruthy();
  });

  it('steps through the changed files', async () => {
    await show();
    await enterCodeView();
    await editorEl();

    await userEvent.click(screen.getByRole('button', { name: 'Next changed file' }));
    expect((await editorEl()).dataset['path']).toBe('src/routes.ts');
    expect(screen.getByRole('button', { name: 'Next changed file' })).toHaveProperty(
      'disabled',
      true,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Previous changed file' }));
    expect((await editorEl()).dataset['path']).toBe('src/app.ts');
  });

  it('sets the file’s drafts beside their lines in a margin that scrolls with the code', async () => {
    await show();
    await enterCodeView();
    await editorEl();

    const titles = within(margin())
      .getAllByRole('heading')
      .map((h) => h.textContent);
    expect(titles).toEqual(['Open redirect', 'Missing rate limit']);
    expect(within(margin()).getByText('Rename this')).toBeTruthy(); // your draft, no title
    expect(offset(marginCard('Missing rate limit'))).toBe(39 * LINE);

    geometry.scrollTo(100);
    expect(offset(marginCard('Missing rate limit'))).toBe(39 * LINE - 100);
  });

  it('lists drafts whose line isn’t shown at the top', async () => {
    await show();
    await enterCodeView();
    await editorEl();

    const top = screen.getByRole('list', { name: 'Drafts not on a shown line' });
    expect(within(top).getByText('Gone line')).toBeTruthy();
    expect(within(margin()).queryByText('Gone line')).toBeNull();
  });

  it('cross-highlights: clicking a margin card highlights its lines, clicking a line highlights its card', async () => {
    await show();
    await enterCodeView();
    await editorEl();

    await userEvent.click(within(marginCard('Missing rate limit')).getByRole('heading'));
    expect(marginCard('Missing rate limit').getAttribute('aria-current')).toBe('true');
    expect((await editorEl()).dataset['current']).toBe('2');
    expect((await editorEl()).dataset['reveal']).toBe('40');
    // The current card opens up to show its body and actions; the others stay compact.
    expect(
      within(marginCard('Missing rate limit')).getByRole('button', { name: 'Accept' }),
    ).toBeTruthy();
    expect(
      within(marginCard('Open redirect')).queryByRole('button', { name: 'Accept' }),
    ).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'line 10' }));
    expect(marginCard('Open redirect').getAttribute('aria-current')).toBe('true');
    expect(marginCard('Missing rate limit').getAttribute('aria-current')).toBeNull();
  });

  it('a decision in the margin rolls the card up and moves on to the next suggestion in the code (#41)', async () => {
    await show();
    await enterCodeView();
    await editorEl();
    await userEvent.click(within(marginCard('Open redirect')).getByRole('heading'));

    await userEvent.click(
      within(marginCard('Open redirect')).getByRole('button', { name: 'Accept' }),
    );

    await waitFor(() =>
      expect(marginCard('Missing rate limit').getAttribute('aria-current')).toBe('true'),
    );
    expect(document.activeElement).toBe(marginCard('Missing rate limit'));
    expect((await editorEl()).dataset['current']).toBe('2');
    expect((await editorEl()).dataset['reveal']).toBe('40');
    const done = marginCard('Open redirect');
    expect(done.textContent).toContain('accepted');
    expect(within(done).getByRole('button', { name: 'Expand Open redirect' })).toBeTruthy();
    expect(within(done).queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('Save in the margin accepts the draft unchanged and moves on, as Accept does', async () => {
    const fetchMock = await show();
    await enterCodeView();
    await editorEl();
    await userEvent.click(within(marginCard('Open redirect')).getByRole('heading'));

    await userEvent.click(
      within(marginCard('Open redirect')).getByRole('button', { name: 'Edit' }),
    );
    await userEvent.click(
      within(marginCard('Open redirect')).getByRole('button', { name: 'Save' }),
    );

    await waitFor(() =>
      expect(marginCard('Missing rate limit').getAttribute('aria-current')).toBe('true'),
    );
    expect(marginCard('Open redirect').textContent).toContain('accepted');
    expect(sentJson(callsTo(fetchMock, '/api/sessions/1/drafts/1', 'PATCH')[0])).toEqual({
      body: '**Open redirect**\n\nBody.',
      state: 'accepted',
    });
  });

  it('the current draft’s file:line chip, clicked again, leaves the code view for the list (#41)', async () => {
    await show();
    await goTo('In routes', 'src/routes.ts:3');
    await editorEl();
    const chip = within(marginCard('In routes')).getByRole('button', {
      name: 'Go to src/routes.ts:3',
    });
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    expect(chip.title).toBe('Close code');

    await userEvent.click(chip);
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull());
    expect(screen.getByRole('main').className).not.toContain('full');
    expect(screen.getByRole('region', { name: 'Drafts' })).toBeTruthy();
  });

  it('enters and leaves from the slide-out pane beside the map; Esc leaves', async () => {
    await show();
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));
    await editorEl();

    await userEvent.click(screen.getByRole('button', { name: 'Expand to code view' }));
    expect(screen.getByRole('main').className).toContain('full');

    await userEvent.click(screen.getByRole('button', { name: 'Code beside the diagram' }));
    expect(screen.getByRole('main').className).not.toContain('full');
    expect(screen.getByRole('region', { name: /^Code of / })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Expand to code view' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull());
    expect(screen.getByRole('main').className).not.toContain('full');
  });

  it('Esc with the focus inside the editor of the pane beside the map closes the pane', async () => {
    await show();
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));
    const inEditor = within(await editorEl()).getByRole('button', {
      name: 'select head lines 3-5',
    });
    inEditor.focus();

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull());
  });

  it("Esc typed into an agent's Extra instructions, outside the pane beside the map, leaves the pane open", async () => {
    await show();
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));
    await editorEl();
    await userEvent.click(screen.getByRole('article', { name: 'Security' }));
    const detail = screen.getByRole('region', { name: 'Security details' });
    await userEvent.click(within(detail).getByRole('textbox', { name: 'Extra instructions' }));

    await userEvent.keyboard('{Escape}');
    await new Promise((r) => setTimeout(r, 200));

    expect(screen.getByRole('region', { name: /^Code of / })).toBeTruthy();
  });

  it("opens a node's files at their first change: the first file, then another tab", async () => {
    await show({
      changedFiles: [aChangedFileAt('src/app.ts', 40), aChangedFileAt('src/routes.ts', 60)],
    });
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));

    const ed = await editorEl();
    expect(ed.dataset['path']).toBe('src/app.ts');
    expect(ed.dataset['reveal']).toBe('40');

    await userEvent.click(screen.getByRole('tab', { name: 'src/routes.ts' }));
    await waitFor(async () => expect((await editorEl()).dataset['path']).toBe('src/routes.ts'));
    expect((await editorEl()).dataset['reveal']).toBe('60');
  });

  describe('a jump to a draft at src/app.ts:7, whose first change is at 40', () => {
    const early = aDraft({ id: 6, line: 7, endLine: 7, body: '**Early**\n\nBody.' });
    const jumped = () =>
      show({
        initial: [...drafts, early],
        changedFiles: [aChangedFileAt('src/app.ts', 40), changed('src/routes.ts')],
      });
    const openNode = async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));
      return editorEl();
    };

    it("keeps its line across the node's tabs, and forgets it once the code closes", async () => {
      await jumped();
      await showMap();
      await openNode();
      await userEvent.click(screen.getByRole('button', { name: 'Expand to code view' }));
      await userEvent.click(within(margin()).getByRole('button', { name: 'Go to src/app.ts:7' }));
      expect((await editorEl()).dataset['reveal']).toBe('7');

      await userEvent.click(screen.getByRole('tab', { name: 'src/routes.ts' }));
      await waitFor(async () => expect((await editorEl()).dataset['path']).toBe('src/routes.ts'));
      await userEvent.click(screen.getByRole('tab', { name: 'src/app.ts' }));
      await waitFor(async () => expect((await editorEl()).dataset['path']).toBe('src/app.ts'));
      expect((await editorEl()).dataset['reveal']).toBe('7');

      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull());
      expect((await openNode()).dataset['reveal']).toBe('40');
    });

    it('forgets it on Next then Previous in the full-screen code view', async () => {
      await jumped();
      await goTo('Early', 'src/app.ts:7');
      expect((await editorEl()).dataset['reveal']).toBe('7');

      await userEvent.click(screen.getByRole('button', { name: 'Next changed file' }));
      await waitFor(async () => expect((await editorEl()).dataset['path']).toBe('src/routes.ts'));
      await userEvent.click(screen.getByRole('button', { name: 'Previous changed file' }));
      await waitFor(async () => expect((await editorEl()).dataset['path']).toBe('src/app.ts'));

      expect((await editorEl()).dataset['reveal']).toBe('40');
      expect(codeAt).toHaveBeenLastCalledWith({ file: 'src/app.ts', line: 40 }, true);
    });
  });

  it("opens a node's file outside the PR read-only with no reveal, and full screen at line 1", async () => {
    const readmeMap = {
      ...graph,
      nodes: graph.nodes.map((n) => ({ ...n, files: ['README.md'] })),
    };
    await show({ map: readmeMap });
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));

    expect(await screen.findByRole('region', { name: 'Read-only README.md' })).toBeTruthy();
    expect((await editorEl()).dataset['reveal']).toBe('');

    await userEvent.click(screen.getByRole('button', { name: 'Expand to code view' }));
    await waitFor(() =>
      expect(codeAt).toHaveBeenLastCalledWith({ file: 'README.md', line: 1 }, false),
    );
  });

  it('shows only the code: no rail or drafts list, with its own file picker and Back to drafts', async () => {
    await show();
    await enterCodeView();
    expect(screen.queryByRole('navigation', { name: 'Session' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Drafts' })).toBeNull();

    const picker = screen.getByRole('combobox', { name: 'Changed file' });
    await userEvent.selectOptions(picker, 'src/routes.ts');
    expect((await editorEl()).dataset['path']).toBe('src/routes.ts');

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull());
    expect(screen.getByRole('navigation', { name: 'Session' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Drafts' })).toBeTruthy();
  });

  it('names its one file once, in the picker: no title or tab repeating it', async () => {
    await show();
    await enterCodeView();
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Changed file' }),
      'src/routes.ts',
    );
    const bar = screen.getByRole('region', { name: /^Code of / });
    await waitFor(() => expect(within(bar).queryAllByRole('tab')).toHaveLength(0));
    expect(within(bar).queryAllByText('src/routes.ts', { ignore: 'option' })).toHaveLength(0);
  });

  it('opens a draft in the code view from its one chip, selected at its lines (#123)', async () => {
    await show({ changedFiles: [changed('src/app.ts'), aChangedFileAt('src/routes.ts', 118)] });
    const card = queueCard('In routes');
    expect(within(card).queryByRole('button', { name: 'Open in code view' })).toBeNull();
    const chip = within(card).getByRole('button', { name: 'Go to src/routes.ts:3' });

    await userEvent.click(chip);

    expect(screen.getByRole('main').className).toContain('full');
    const ed = await editorEl();
    expect(ed.dataset['path']).toBe('src/routes.ts');
    expect(ed.dataset['reveal']).toBe('3');
    expect(marginCard('In routes').getAttribute('aria-current')).toBe('true');
  });

  it('marks the line a link in a draft’s text leads to, keeping the draft beside its own line', async () => {
    const linking = drafts.map((d) =>
      d.id === 2
        ? { ...d, body: '**Missing rate limit**\n\nSee src/app.ts:70 and src/routes.ts:3.' }
        : d,
    );
    await show({ initial: linking });

    await userEvent.click(
      within(queueCard('Missing rate limit')).getByRole('button', { name: 'src/app.ts:70' }),
    );

    expect((await editorEl()).dataset['reveal']).toBe('70');
    expect(within(margin()).getAllByText('Missing rate limit')).toHaveLength(1);
    expect(offset(marginCard('Missing rate limit'))).toBe(39 * LINE);

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    await userEvent.click(
      within(queueCard('Missing rate limit')).getByRole('button', { name: 'src/routes.ts:3' }),
    );
    expect((await editorEl()).dataset['path']).toBe('src/routes.ts');
    expect(within(margin()).queryByText('Missing rate limit')).toBeNull();
  });

  it('opens the code when the drafts re-render while the link is pressed', async () => {
    const linking = drafts.map((d) =>
      d.id === 2 ? { ...d, body: '**Missing rate limit**\n\nSee src/app.ts:70.' } : d,
    );
    await show({ initial: linking });
    const link = within(queueCard('Missing rate limit')).getByRole('button', {
      name: 'src/app.ts:70',
    });
    link.addEventListener('mousedown', () => {
      FakeEventSource.all.emit('runs', [{ ...cartographer }, { ...security }]);
    });

    await userEvent.click(link);

    const ed = await editorEl();
    expect(ed.dataset['reveal']).toBe('70');
    expect(ed.dataset['path']).toBe('src/app.ts');
  });

  it('opens a finding in the code view from the agent detail', async () => {
    await show();
    await userEvent.click(
      within(screen.getByRole('navigation', { name: 'Session' })).getByText('Security'),
    );
    const detail = await screen.findByRole('region', { name: 'Security details' });
    const card = cardIn(detail, 'Missing rate limit', 'article');

    await userEvent.click(within(card).getByRole('button', { name: 'Open in code view' }));

    expect(screen.getByRole('main').className).toContain('full');
    expect((await editorEl()).dataset['reveal']).toBe('40');
    expect(marginCard('Missing rate limit').getAttribute('aria-current')).toBe('true');
  });
});

describe('Back to Explain (#68)', () => {
  const BACK = '← Back to Explain app.ts:10-12';
  const backBar = () => screen.queryByRole('button', { name: BACK });
  const codeOf = (title: string) => screen.queryByRole('region', { name: `Code of ${title}` });
  async function followFromApp(ref: 'Follow to README.md:5' | 'Follow within the file') {
    await show({ changedFiles: [aChangedFileAt('src/app.ts', 30), changed('src/routes.ts')] });
    await goTo('Open redirect', 'src/app.ts:10–12');
    const ed = await editorEl();
    expect(document.querySelector('.explain-back')).toBeNull(); // no origin yet: no bar at all
    await userEvent.click(within(ed).getByRole('button', { name: ref }));
  }

  it('following a reference shows the Back bar; Back returns to the code and reopens the explanation', async () => {
    await followFromApp('Follow to README.md:5');
    expect(codeOf('README.md')).toBeTruthy();
    const back = screen.getByRole('button', { name: BACK });
    expect(back.getAttribute('title')).toBe('Back to src/app.ts:10-12 and its explanation');

    await userEvent.click(back);

    expect(codeOf('src/app.ts')).toBeTruthy();
    const ed = await editorEl();
    expect(ed.dataset['path']).toBe('src/app.ts');
    expect(ed.dataset['reopen']).toBe('10-12');
    expect(backBar()).toBeNull();
  });

  it('works the same within one file', async () => {
    await followFromApp('Follow within the file');
    expect((await editorEl()).dataset['reveal']).toBe('40');

    await userEvent.click(screen.getByRole('button', { name: BACK }));

    expect((await editorEl()).dataset['reopen']).toBe('10-12');
    expect(backBar()).toBeNull();
  });

  it('✕ dismisses it and leaves the code where it is', async () => {
    await followFromApp('Follow to README.md:5');

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss Back to Explain' }));

    expect(backBar()).toBeNull();
    expect(codeOf('README.md')).toBeTruthy();
  });

  it('stays while browsing, and goes when the code closes', async () => {
    await followFromApp('Follow within the file');
    await userEvent.click(screen.getByRole('button', { name: 'Next changed file' }));
    expect((await editorEl()).dataset['path']).toBe('src/routes.ts');
    expect(backBar()).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Code of / })).toBeNull());
    await goTo('Open redirect', 'src/app.ts:10–12');
    await editorEl();
    expect(backBar()).toBeNull();
  });
});

describe('a new comment in the code view', () => {
  const box = () => screen.getByRole('textbox', { name: 'New draft on src/app.ts:3–5' });
  async function openCommentForm() {
    const fetchMock = await show();
    await enterCodeView();
    await editorEl();
    await userEvent.click(screen.getByRole('button', { name: 'select head lines 3-5' }));
    return fetchMock;
  }

  it('warns before the page unloads while the comment form holds text', async () => {
    await openCommentForm();
    expect(unloadBlocked()).toBe(false);

    await userEvent.type(box(), '  {Enter}\t ');
    expect(unloadBlocked()).toBe(false);

    await userEvent.clear(box());
    await userEvent.type(box(), 'Extract this');
    expect(unloadBlocked()).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New draft on/ })).toBeNull());
    expect(unloadBlocked()).toBe(false);
  });

  it('makes the added draft current, shown in full beside its lines', async () => {
    await openCommentForm();
    await userEvent.click(within(marginCard('Open redirect')).getByRole('heading'));
    await userEvent.type(box(), 'Line one{Enter}Line two{Enter}Line three');
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));

    await waitFor(() =>
      expect(
        within(margin())
          .getAllByRole('listitem')
          .find((li) => li.getAttribute('aria-current') === 'true')?.textContent,
      ).toContain('Line three'),
    );
    expect(marginCard('Open redirect').getAttribute('aria-current')).toBeNull();
  });

  it('keeps warning after adding the comment fails', async () => {
    await openCommentForm();
    await userEvent.type(box(), 'Extract this');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'disk full' }, { status: 500 }));
    await userEvent.click(screen.getByRole('button', { name: 'Add draft' }));
    expect((await screen.findByRole('alert')).textContent).toBe('disk full');
    expect(box()).toHaveProperty('value', 'Extract this');
    expect(unloadBlocked()).toBe(true);
  });

  const posted = (fetchMock: ReturnType<typeof stubApi>) =>
    callsTo(fetchMock, '/api/sessions/1/drafts').map(sentJson);

  it.each([
    ['Ctrl', '{Control>}{Enter}{/Control}'],
    ['Cmd', '{Meta>}{Enter}{/Meta}'],
  ])('adds the draft on %s+Enter and closes the box', async (_, keys) => {
    const fetchMock = await openCommentForm();
    await userEvent.type(box(), 'Extract this');
    await userEvent.type(box(), keys);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New draft on/ })).toBeNull());
    expect(posted(fetchMock)).toEqual([expect.objectContaining({ body: 'Extract this' })]);
  });

  it('adds a newline on plain Enter and posts nothing', async () => {
    const fetchMock = await openCommentForm();
    await userEvent.type(box(), 'Line one{Enter}');
    expect(box()).toHaveProperty('value', 'Line one\n');
    expect(posted(fetchMock)).toEqual([]);
  });

  it('posts nothing on Ctrl+Enter in a blank box', async () => {
    const fetchMock = await openCommentForm();
    await userEvent.type(box(), '  {Control>}{Enter}{/Control}');
    expect(posted(fetchMock)).toEqual([]);
    expect(box()).toBeDefined();
  });

  it('posts once when Ctrl+Enter is pressed twice while the first save runs', async () => {
    const fetchMock = await openCommentForm();
    const answer = fetchMock.getMockImplementation();
    if (!answer) throw new Error('fetch has no implementation');
    const held = Promise.withResolvers<undefined>();
    fetchMock.mockImplementation(async (url, init) => {
      if (url === '/api/sessions/1/drafts' && init?.method === 'POST') await held.promise;
      return answer(url, init);
    });
    await userEvent.type(box(), 'Extract this');
    await userEvent.type(box(), '{Control>}{Enter}{/Control}');
    await userEvent.type(box(), '{Control>}{Enter}{/Control}');
    held.resolve(undefined);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /New draft on/ })).toBeNull());
    expect(posted(fetchMock)).toHaveLength(1);
  });

  it('stops warning when another file is opened over a comment form with text', async () => {
    await openCommentForm();
    await userEvent.type(box(), 'Extract this');
    await userEvent.click(screen.getByRole('button', { name: 'Next changed file' }));
    expect((await editorEl()).dataset['path']).toBe('src/routes.ts');
    expect(unloadBlocked()).toBe(false);
  });
});

describe('closing the code pane with a comment typed', () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^New draft on / });
  const question = () => screen.queryAllByRole('dialog', { name: 'Leave this screen?' });
  const pane = () => screen.queryByRole('region', { name: /^Code of / });
  const closeButton = () => screen.getByRole('button', { name: 'Close code view' });
  const answer = async (reply: 'Leave' | 'Stay') =>
    userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave this screen?' })).getByRole(
        'button',
        { name: reply },
      ),
    );

  async function typeInPane() {
    await show();
    render(<LeaveQuestion />);
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Open App routes' }));
    await editorEl();
    await userEvent.click(screen.getByRole('button', { name: 'select head lines 3-5' }));
    await userEvent.type(box(), 'Extract this');
  }

  it('asks in the page; Stay keeps the pane and the text', async () => {
    await typeInPane();

    await userEvent.click(closeButton());
    await answer('Stay');

    expect(question()).toHaveLength(0);
    expect(pane()).toBeTruthy();
    expect(box().value).toBe('Extract this');
  });

  it('pressing close twice while asked shows one question', async () => {
    await typeInPane();

    fireEvent.click(closeButton());
    fireEvent.click(closeButton());

    await waitFor(() => expect(question()).toHaveLength(1));
  });

  it('after Stay, close asks again, and Leave then closes', async () => {
    await typeInPane();
    await userEvent.click(closeButton());
    await answer('Stay');

    await userEvent.click(closeButton());
    await answer('Leave');

    await waitFor(() => expect(pane()).toBeNull());
  });

  it('Esc in the chat box with a question typed asks; Stay keeps the pane and the question', async () => {
    await show();
    render(<LeaveQuestion />);
    await showMap();
    await userEvent.click(screen.getByRole('button', { name: 'Chat about App routes' }));
    const ask = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Ask about App routes',
    });
    await userEvent.type(ask, 'Why?');

    await userEvent.keyboard('{Escape}');
    await answer('Stay');

    expect(pane()).toBeTruthy();
    expect(ask.value).toBe('Why?');
  });
});
