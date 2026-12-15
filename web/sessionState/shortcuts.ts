// A modal <dialog> is open (posting a review, #15): the page behind it takes no keys, wherever
// the focus is (it can fall back to the page when the focused control goes away).
export const modalIsOpen = (): boolean => document.querySelector('dialog[open]') !== null;

// A key the session's shortcuts leave alone: pressed with a modifier, already handled, typed
// into a field (or Monaco), or meant for an open modal.
export function keyIsTaken(e: KeyboardEvent | React.KeyboardEvent): boolean {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || modalIsOpen()) return true;
  const t = e.target instanceof Element ? e.target : null;
  return !!t?.closest('textarea, input, select, [contenteditable], .monaco-editor');
}
