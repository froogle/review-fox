import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// After every test: unmount what it rendered, then remove its stubs, so nothing unmounts without
// them, and go back to the bare URL, so no test starts on the screen another left. A test file's
// own afterEach runs before this one.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
  if (typeof window !== 'undefined') window.history.replaceState(null, '', '/');
});

// jsdom has no EventSource. Components that subscribe to SSE (AgentSidebar) get a silent
// stand-in by default; tests that care stub their own with vi.stubGlobal.
if (!('EventSource' in globalThis)) {
  Object.assign(globalThis, {
    EventSource: class {
      addEventListener() {}
      close() {}
    },
  });
}

// jsdom has none of these. Defined directly, not with vi.stubGlobal, so they outlast the
// vi.unstubAllGlobals() above. No media query matches and nothing is ever measured; React Flow
// reads the zoom (m22) of a transform.
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false }),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  DOMMatrixReadOnly: class {
    m22 = 1;
  },
});

// user-event gives its mouse events a null `view` (own getter, set via Object.defineProperty);
// d3-drag (diagram nodes) reads event.view.document on mousedown. Default that view to the window.
if (typeof window !== 'undefined') {
  const define = Object.defineProperty;
  Object.defineProperty = <T>(obj: T, key: PropertyKey, desc: PropertyDescriptor): T => {
    if (key === 'view' && desc.get && obj instanceof UIEvent) {
      return define(obj, key, { ...desc, get: (): unknown => desc.get?.() ?? window });
    }
    return define(obj, key, desc);
  };
}

// jsdom has no SVG layout; React Flow measures edge labels with getBBox.
if (typeof SVGElement !== 'undefined' && !('getBBox' in SVGElement.prototype)) {
  Object.assign(SVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 0, height: 0 }) });
}

// jsdom has <dialog> without its modal API. Stand-ins for what a browser does: showModal() opens
// it and focuses its first control, or nothing inside it if it has none; close() closes it and fires `close`; Escape, once the keydown has been dispatched and unless
// it was handled, fires a cancelable `cancel` at the open modal and closes it unless that was
// prevented.
if (typeof HTMLDialogElement !== 'undefined' && !('showModal' in HTMLDialogElement.prototype)) {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
      const control = this.querySelector<HTMLElement>(
        ':is(button, input, select, textarea):enabled, a[href], [tabindex]',
      );
      if (control) control.focus();
      else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    },
    close(this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    },
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // After every keydown listener has run, like the browser's close request.
    queueMicrotask(() => {
      if (e.defaultPrevented) return;
      const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
      if (!(dialog instanceof HTMLDialogElement)) return;
      if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    });
  });
}
