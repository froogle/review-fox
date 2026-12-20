import type { ReactNode } from 'react';

import type { DiffSize } from '../api';
import { useSessionWords } from '../sessionState/sessionWords';
import { useJson } from '../ui/useJson';

// Spec §4 / §6.5: over the threshold, reviewers only get the file list and stats.
export function LargePrBadge({ sessionId }: { sessionId: number }): ReactNode {
  // The badge is only a hint: without the size it stays hidden.
  const { data: size } = useJson<DiffSize>(`/api/sessions/${sessionId}/size`);
  const words = useSessionWords();

  if (!size?.large) return null;
  return (
    <span
      className="badge status-working"
      title={`${words.large}: review quality may degrade. ${size.changedLines} changed lines (threshold ${size.threshold}, excluding ${size.excluded.length} lockfile/generated/vendored files). Reviewers get the file list and stats instead of the full diff.`}
    >
      {words.large}
    </span>
  );
}
