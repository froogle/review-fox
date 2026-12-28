import { act, render } from '@testing-library/react';
import type * as monaco from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewThread } from '../api';
import { aThread } from '../testing/builders';
import { initialThreadDisplay, type ThreadDisplay } from './threadDisplay';
import { anchorBaseLine, useThreadZones } from './threadZones';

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
  };
  let changes: monaco.editor.ILineChange[] | null = null;
  const diffListeners = new Set<() => void>();
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stub of the few diff editor members the hook uses
  const editor = {
    getModifiedEditor: () => head,
    getLineChanges: () => changes,
    onDidUpdateDiff: (listener: () => void) => {
      diffListeners.add(listener);
      return { dispose: () => diffListeners.delete(listener) };
    },
  } as unknown as monaco.editor.IStandaloneDiffEditor;
  const monacoRenders = () => {
    for (const zone of zones.values()) dom.append(zone.domNode);
  };
  const diffArrives = () => {
    changes = [];
    act(() => {
      for (const l of diffListeners) l();
    });
  };
  return { editor, dom, zones, added, laidOut, monacoRenders, diffArrives };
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
  return <>{useThreadZones(editor, threads, display)}</>;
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
    const { added } = showThreads([onLine47]);
    expect(
      added.map(({ afterLineNumber, heightInPx }) => ({ afterLineNumber, heightInPx })),
    ).toEqual([{ afterLineNumber: 47, heightInPx: 28 + CARD_MARGIN }]);
  });

  it('falls back to 60px when the card measures 0', () => {
    const { added } = showThreads([onLine47]);
    expect(added.map((z) => z.heightInPx)).toEqual([60]);
  });

  it('leaves no measuring host in the editor, and the card inside its zone', () => {
    cardHeight = 28;
    const { dom, zones, added } = showThreads([onLine47]);
    expect(dom.childElementCount).toBe(0);
    const zone = zones.get(added[0]?.id ?? '');
    expect(zone?.domNode.querySelector('.rb-thread-zone')).not.toBeNull();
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

  it('re-adds the zones at their measured height when the diff arrives', () => {
    cardHeight = 28;
    const { added, monacoRenders, diffArrives } = showThreads([onLine47]);
    monacoRenders();
    diffArrives();
    expect(added.map((z) => z.heightInPx)).toEqual([36, 36]);
  });
});
