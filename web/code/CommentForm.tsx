import { type JSX, useState } from 'react';

import type { LineRange } from '../api';
import { where } from '../sessionState/draftQueue';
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
  const blank = body.trim() === '';
  const { error, run } = useAction(() => onSubmit(body));
  useBlockUnload(!blank);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <textarea
        aria-label={`Comment on ${where(file, range)}`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <button type="submit" disabled={blank}>
        Add comment
      </button>
      {error !== null && <span role="alert">{error}</span>}
    </form>
  );
}
