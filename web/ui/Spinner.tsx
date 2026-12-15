import type { JSX } from 'react';

// Small CSS spinner (`.spinner` in web/styles/components.css). Decorative: always put text next to it
// that says what is loading.
export function Spinner(): JSX.Element {
  return <span className="spinner" aria-hidden />;
}
