import { type JSX, useState } from 'react';

import type { LineRange } from '../api';
import { where } from '../sessionState/draftQueue';
import { useSessionWords } from '../sessionState/sessionWords';

export function CommentForm({
  file,
  range,
  onSubmit,
}: {
  file: string;
  range: LineRange;
  onSubmit: (body: string) => Promise<void>;
}): JSX.Element {
  const [body, setBody] = useState('');
  const words = useSessionWords();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(body);
      }}
    >
      <label className="stack comment-form-label">
        {`New draft on ${where(file, range)}`}
        <textarea value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <button type="submit" disabled={!body.trim()}>
        Add draft
      </button>
      <p className="muted">{words.draftNote}</p>
    </form>
  );
}
