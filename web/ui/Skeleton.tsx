import type { JSX } from 'react';

// Grey placeholder bars in a panel while a list loads. `label` says what is loading.
export function Skeleton({ label, rows }: { label: string; rows: number }): JSX.Element {
  return (
    <div className="panel" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton" />
      ))}
    </div>
  );
}
