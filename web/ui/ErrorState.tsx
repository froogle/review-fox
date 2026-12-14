import type { JSX } from 'react';

// The announced red box for something that failed: what failed, the error itself, and Retry if
// there is something to run again.
export function ErrorState({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: string;
  onRetry?: (() => void) | undefined;
}): JSX.Element {
  return (
    <div role="alert" className="error-state">
      {title}
      <pre>{error}</pre>
      {onRetry && <button onClick={onRetry}>Retry</button>}
    </div>
  );
}
