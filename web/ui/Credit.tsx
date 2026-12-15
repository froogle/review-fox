import type { JSX } from 'react';

// The copyright line at the foot of the home screen and of the session's left rail (#43).
export function Credit(): JSX.Element {
  return (
    <p className="credit">
      © 2026, Peter Wright ·{' '}
      <a href="https://github.com/froogle/review-fox" target="_blank" rel="noopener noreferrer">
        GitHub
      </a>
    </p>
  );
}
