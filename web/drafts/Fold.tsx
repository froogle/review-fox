import type { JSX, ReactNode } from 'react';

// A group of drafts folded away under its label. `open`: opens it (when one of its drafts becomes
// current); the user can open and close it by hand as well.
export function Fold({
  label,
  open = false,
  children,
}: {
  label: string;
  open?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <details className="decided-drafts" aria-label={label} open={open}>
      <summary>{label}</summary>
      {children}
    </details>
  );
}
