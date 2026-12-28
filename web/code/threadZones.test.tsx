import { act, render, renderHook } from '@testing-library/react';
import type * as monaco from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewThread } from '../api';
import { aThread } from '../testing/builders';
import { initialThreadDisplay, type ThreadDisplay } from './threadDisplay';
import { anchorBaseLine, useLineChanges, useThreadZones } from './threadZones';

// Line changes as Monaco's getLineChanges() reports them (end 0 = empty range on that side).
const change = (os: number, oe: number, ms: number, me: number) => ({
  originalStartLineNumber: os,
  originalEndLineNumber: oe,
  modifiedStartLineNumber: ms,
  modifiedEndLineNumber: me,
});

describe('anchorBaseLine (LEFT threads in the inline diff)', () => {
  // base: 1..33, head: 1..30. Base 8-11 replaced by head 8; base 13 -> head 10; base 15 -> head 12.
  const changes = [change(8, 11, 8, 8), change(13, 13, 10, 10), change(15, 15, 12, 12)];

  it('puts a thread on a removed line after the removed block, before the inserted lines', () => {
    expect(anchorBaseLine(changes, 9)).toEqual({ afterLineNumber: 7, removed: true });
    expect(anchorBaseLine(changes, 13)).toEqual({ afterLineNumber: 9, removed: true });
  });

  it('maps an unchanged base line to the same line in head', () => {
    expect(anchorBaseLine(changes, 3)).toEqual({ afterLineNumber: 3, removed: false });
    expect(anchorBaseLine(changes, 12)).toEqual({ afterLineNumber: 9, removed: false });
    expect(anchorBaseLine(changes, 32)).toEqual({ afterLineNumber: 29, removed: false });
  });

  it('handles pure deletions and pure insertions', () => {
    // base 5-6 deleted after head line 4; 2 lines inserted after base 10 as head 9-10.
    const c = [change(5, 6, 4, 0), change(10, 0, 9, 10)];
    expect(anchorBaseLine(c, 6)).toEqual({ afterLineNumber: 4, removed: true });
    expect(anchorBaseLine(c, 7)).toEqual({ afterLineNumber: 5, removed: false });
    expect(anchorBaseLine(c, 11)).toEqual({ afterLineNumber: 11, removed: false });
  });
});

const CARD_MARGIN = 8;
const ZONE_WIDTH = '770px';

function stubEditor() {
  const dom = document.createElement('div');
  document.body.append(dom);
  const zones = new Map<string, monaco.editor.IViewZone>();
  const added: { id: string; afterLineNumber: number; heightInPx: number | undefined }[] = [];
  const laidOut: { id: string; heightInPx: number | undefined }[] = [];
  let next = 0;
  const accessor = {
    addZone: (zone: monaco.editor.IViewZone) => {
      const id = String(++next);
      zones.set(id, zone);
      added.push({ id, afterLineNumber: zone.afterLineNumber, heightInPx: zone.heightInPx });
      return id;
    },
    layoutZone: (id: string) => {
      laidOut.push({ id, heightInPx: zones.get(id)?.heightInPx });
    },
    removeZone: (id: string) => {
      zones.get(id)?.domNode.remove();
      zones.delete(id);
    },
  };
  const head = {
    changeViewZones: (cb: (acc: typeof accessor) => void) => cb(accessor),
    getLayoutInfo: () => ({ contentWidth: 800, verticalScrollbarWidth: 14 }),
    getDomNode: () => dom,
    onDidLayoutChange: () => ({ dispose: () => {} }),
    getScrollLeft: () => 0,
    onDidScrollChange: () => ({ dispose: () => {} }),
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stub of the few diff editor members the hook uses
  const editor = {
    getModifiedEditor: () => head,
    getLineChanges: () => null,
    onDidUpdateDiff: () => ({ dispose() {} }),
  } as unknown as monaco.editor.IStandaloneDiffEditor;
  const monacoRenders = () => {
    for (const zone of zones.values()) dom.append(zone.domNode);
  };
  return { editor, dom, added, laidOut, monacoRenders };
}

let cardHeight = 0;
let editorDom: HTMLElement | null = null;
const observers: { cb: ResizeObserverCallback; ro: ResizeObserver }[] = [];
const ownHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

beforeEach(() => {
  cardHeight = 0;
  observers.length = 0;
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      const laidOutInEditor =
        this.classList.contains('rb-thread-zone') &&
        editorDom?.contains(this) === true &&
        this.style.maxWidth === ZONE_WIDTH;
      return laidOutInEditor ? cardHeight : 0;
    },
  });
  vi.stubGlobal(
    'ResizeObserver',
    class implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observers.push({ cb, ro: this });
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  if (ownHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', ownHeight);
  editorDom?.remove();
  editorDom = null;
});

const display: ThreadDisplay = {
  state: initialThreadDisplay('all'),
  setMode: () => {},
  toggle: () => {},
  hide: () => {},
};

function Zones({
  editor,
  threads,
}: {
  editor: monaco.editor.IStandaloneDiffEditor;
  threads: ReviewThread[];
}) {
  return <>{useThreadZones(editor, threads, display, null)}</>;
}

function showThreads(threads: ReviewThread[]) {
  const stub = stubEditor();
  editorDom = stub.dom;
  render(<Zones editor={stub.editor} threads={threads} />);
  return stub;
}

const reflow = () => {
  act(() => {
    for (const { cb, ro } of observers) cb([], ro);
  });
};

describe('useThreadZones (a thread zone starts at its card’s height)', () => {
  const onLine47 = aThread({ line: 47 });

  it('adds the zone under the thread’s line at the card’s measured height', () => {
    cardHeight = 28;
    const { dom, added } = showThreads([onLine47]);
    expect(
      added.map(({ afterLineNumber, heightInPx }) => ({ afterLineNumber, heightInPx })),
    ).toEqual([{ afterLineNumber: 47, heightInPx: 28 + CARD_MARGIN }]);
    expect(dom.childElementCount).toBe(0);
  });

  it('falls back to 60px when the card measures 0', () => {
    const { added } = showThreads([onLine47]);
    expect(added.map((z) => z.heightInPx)).toEqual([60]);
  });

  it('resizes the zone when the card reflows, and only when its height changes', () => {
    cardHeight = 28;
    const { added, laidOut, monacoRenders } = showThreads([onLine47]);
    monacoRenders();
    reflow();
    expect(laidOut).toEqual([]);
    cardHeight = 50;
    reflow();
    expect(laidOut).toEqual([{ id: added[0]?.id, heightInPx: 50 + CARD_MARGIN }]);
  });
});

describe('useLineChanges (the diff’s line changes, for wrapping and thread zones)', () => {
  function diffEditor(first: monaco.editor.ILineChange[]) {
    let current = first;
    let onUpdate = () => {};
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stub of the two diff editor members the hook uses
    const editor = {
      getLineChanges: () => current,
      onDidUpdateDiff: (cb: () => void) => {
        onUpdate = cb;
        return { dispose() {} };
      },
    } as unknown as monaco.editor.IStandaloneDiffEditor;
    const update = (next: monaco.editor.ILineChange[]) => {
      current = next;
      act(() => onUpdate());
    };
    return { editor, update };
  }
  const lineChange = (...args: [number, number, number, number]) => ({
    ...change(...args),
    charChanges: undefined,
  });

  it('gives the changes the diff already has, with no update event', () => {
    const computed = [lineChange(3, 3, 3, 3)];
    const { editor } = diffEditor(computed);
    const { result } = renderHook(() => useLineChanges(editor));
    expect(result.current).toEqual(computed);
  });

  it('replaces them when the diff updates', () => {
    const { editor, update } = diffEditor([lineChange(3, 3, 3, 3)]);
    const { result } = renderHook(() => useLineChanges(editor));
    const next = [lineChange(5, 6, 5, 0)];
    update(next);
    expect(result.current).toEqual(next);
  });

  it('gives null with no editor', () => {
    const { result } = renderHook(() => useLineChanges(null));
    expect(result.current).toBeNull();
  });
});
