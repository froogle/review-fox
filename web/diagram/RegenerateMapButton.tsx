import type { JSX } from 'react';

import { postJson } from '../api';
import { useSessionWords } from '../sessionState/sessionWords';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';

// Spec §7 Caching: re-runs the Cartographer with a fresh base architecture map instead of the
// cached one. Progress of the run itself shows in the diagram area and the sidebar card.
export function RegenerateMapButton({
  sessionId,
  disabled,
}: {
  sessionId: number;
  disabled?: boolean;
}): JSX.Element {
  const words = useSessionWords();
  const { pending, error, run } = useAction(() =>
    postJson(`/api/sessions/${sessionId}/agents/cartographer/run`, { regenerateBaseMap: true }),
  );

  return (
    <div className="regenerate-map">
      <button
        type="button"
        className="btn-subtle"
        disabled={disabled === true || pending}
        onClick={() => void run()}
        title={`Rebuild the cached architecture map of the base commit, then map ${words.change} on top of it`}
      >
        {pending && <Spinner />} Regenerate map
      </button>
      {error !== null && error !== '' && <p role="alert">Could not regenerate the map: {error}</p>}
    </div>
  );
}
