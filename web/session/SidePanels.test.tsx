import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aChangedFile, aSession } from '../testing/builders';
import { SessionView } from './SessionView';

vi.mock('../code/DiffEditor', () => ({
  DiffEditor: (p: { path: string }) => <div data-testid="editor" data-path={p.path} />,
  CodeEditor: (p: { path: string }) => <div data-testid="editor" data-path={p.path} />,
}));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/sessions/1/files') return Response.json(files);
    if (url.startsWith('/api/sessions/1/diff'))
      return Response.json({
        path: 'src/app.ts',
        oldPath: null,
        base: 'a\n',
        head: 'b\n',
        binary: false,
      });
    return new Response('not found', { status: 404 });
  });
});
const session = aSession();
const files = [aChangedFile()];

const rail = () => screen.queryByRole('navigation', { name: 'Session' });
const railToggle = () => screen.getByRole('button', { name: 'Agents and files' });
const shell = () => {
  const el = document.querySelector<HTMLElement>('.session');
  if (!el) throw new Error('no .session shell');
  return el;
};
const show = () =>
  render(
    <SessionView
      session={session}
      settings={null}
      onClosed={() => {}}
      onLeave={() => {}}
      onSession={() => {}}
    />,
  );

describe('side panels (#38)', () => {
  it('the header toggles the rail; the state is remembered', async () => {
    show();
    expect(rail()).toBeTruthy();
    expect(railToggle().getAttribute('aria-pressed')).toBe('true');
    expect(railToggle().title).toContain('[');

    await userEvent.click(railToggle());
    expect(rail()).toBeNull();
    expect(railToggle().getAttribute('aria-pressed')).toBe('false');

    cleanup();
    show();
    expect(rail()).toBeNull();
  });

  it('the header toggle shows the words "Agents & files" and keeps its name', () => {
    show();
    expect(railToggle().textContent.trim()).toBe('Agents & files');
    expect(railToggle().getAttribute('aria-label')).toBe('Agents and files');
  });

  it('[ toggles the rail, but not while typing', async () => {
    show();
    await userEvent.keyboard('[[');
    expect(rail()).toBeNull();
    await userEvent.keyboard('[[');
    expect(rail()).toBeTruthy();

    const box = document.createElement('textarea');
    document.body.append(box);
    box.focus();
    await userEvent.keyboard('[[');
    expect(rail()).toBeTruthy();
    box.remove();
  });

  it('a collapsed rail leaves a slim edge tab that opens it again', async () => {
    show();
    expect(screen.queryByRole('button', { name: 'Show agents and files' })).toBeNull();
    await userEvent.click(railToggle());

    await userEvent.click(screen.getByRole('button', { name: 'Show agents and files' }));
    expect(rail()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show agents and files' })).toBeNull();
  });

  it('the code view hides the rail on entry; the toggle works there and the rail comes back as it was', async () => {
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Code view' }));
    expect(rail()).toBeNull();
    expect(railToggle().getAttribute('aria-pressed')).toBe('false');

    await userEvent.click(railToggle());
    expect(rail()).toBeTruthy();
    await userEvent.click(railToggle());

    await userEvent.click(screen.getByRole('button', { name: /Back to drafts/ }));
    expect(rail()).toBeTruthy();
    expect(localStorage.getItem('review-fox.railOpen')).toBeNull();
  });

  it('the rail resizes from its right edge with the keyboard, within its limits, and remembers the width', async () => {
    show();
    const handle = screen.getByRole('separator', { name: 'Resize agents and files' });
    handle.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    const wide = Number(handle.getAttribute('aria-valuenow'));
    await userEvent.keyboard('{ArrowLeft}');
    expect(Number(handle.getAttribute('aria-valuenow'))).toBe(wide - 32);
    expect(shell().style.getPropertyValue('--rail-w')).toBe(`${wide - 32}px`);
    expect(localStorage.getItem('review-fox.railWidth')).toBe(String(wide - 32));

    await userEvent.keyboard('{ArrowRight>30/}');
    expect(handle.getAttribute('aria-valuenow')).toBe(handle.getAttribute('aria-valuemax'));
    await userEvent.keyboard('{ArrowLeft>30/}');
    expect(handle.getAttribute('aria-valuenow')).toBe('222');
    expect(localStorage.getItem('review-fox.railWidth')).toBe('222');

    cleanup();
    show();
    expect(shell().style.getPropertyValue('--rail-w')).toBe(
      `${handle.getAttribute('aria-valuemin')}px`,
    );
  });

  it('dragging the rail edge sets the width from the pointer and remembers where the drag ended', async () => {
    show();
    const handle = screen.getByRole('separator', { name: 'Resize agents and files' });
    handle.setPointerCapture = () => {};
    const panel = rail();
    if (!panel) throw new Error('the rail is not shown');
    panel.getBoundingClientRect = () => new DOMRect(0, 0, 272, 0); // left 0, right 272, width 272
    fireEvent.pointerDown(handle, { pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 300 });
    fireEvent.pointerMove(handle, { clientX: 340 });
    fireEvent.pointerUp(handle);
    expect(shell().style.getPropertyValue('--rail-w')).toBe('340px');
    expect(localStorage.getItem('review-fox.railWidth')).toBe('340');
  });

  it('a drag stops at the narrowest rail that still gives the agent cards room for their names', () => {
    show();
    const handle = screen.getByRole('separator', { name: 'Resize agents and files' });
    handle.setPointerCapture = () => {};
    const panel = rail();
    if (!panel) throw new Error('the rail is not shown');
    panel.getBoundingClientRect = () => new DOMRect(0, 0, 272, 0);
    fireEvent.pointerDown(handle, { pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 100 });
    fireEvent.pointerUp(handle);
    expect(shell().style.getPropertyValue('--rail-w')).toBe('222px');
    expect(localStorage.getItem('review-fox.railWidth')).toBe('222');
  });

  describe('in a window too narrow for the saved width', () => {
    const showDrawn = (railDrawn: number) => {
      localStorage.setItem('review-fox.railWidth', '480');
      show();
      const panel = rail();
      if (!panel?.parentElement) throw new Error('the rail is not shown');
      Object.defineProperty(panel.parentElement, 'clientWidth', { value: 800 });
      Object.defineProperty(panel, 'offsetWidth', { value: railDrawn });
      panel.getBoundingClientRect = () => new DOMRect(0, 0, railDrawn, 0);
    };
    const saved = () => localStorage.getItem('review-fox.railWidth');

    it('a drag stops where the main area keeps its minimum', () => {
      showDrawn(320);
      const handle = screen.getByRole('separator', { name: 'Resize agents and files' });
      handle.setPointerCapture = () => {};
      fireEvent.pointerDown(handle, { pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: 450 });
      fireEvent.pointerUp(handle);
      expect(saved()).toBe('320');
    });

    it('an arrow key steps from the width on screen, not the saved one', async () => {
      showDrawn(320);
      screen.getByRole('separator', { name: 'Resize agents and files' }).focus();
      await userEvent.keyboard('{ArrowLeft}');
      expect(saved()).toBe('288');
    });

    it('an arrow key with no room to grow keeps the saved width', async () => {
      showDrawn(320);
      screen.getByRole('separator', { name: 'Resize agents and files' }).focus();
      await userEvent.keyboard('{ArrowRight}');
      expect(saved()).toBe('480');
    });
  });
});
