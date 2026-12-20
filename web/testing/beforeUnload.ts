export const unloadBlocked = (): boolean =>
  !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
