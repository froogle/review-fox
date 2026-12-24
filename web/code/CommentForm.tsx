import { type JSX, useState } from 'react';

import type { LineRange } from '../api';
import { where } from '../sessionState/draftQueue';
import { useSessionWords } from '../sessionState/sessionWords';
import { useAction } from '../ui/useAction';
import { useBlockUnload } from '../ui/useBlockUnload';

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
  const blank = body.trim() === '';
  const { pending, error, run } = useAction(() => onSubmit(body));
  useBlockUnload(!blank);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <label className="stack comment-form-label">
        {`New draft on ${where(file, range)}`}
        <textarea
          className="autogrow"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (!blank && !pending && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </label>
      <button type="submit" disabled={blank}>
        Add draft
      </button>
      <p className="faint">{words.draftNote}</p>
      {error !== null && <span role="alert">{error}</span>}
    </form>
  );
}
