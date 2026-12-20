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
  const add = useAction(() => onSubmit(body));
  useBlockUnload(body.trim() !== '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void add.run();
      }}
    >
      <textarea
        aria-label={`Comment on ${where(file, range)}`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <button type="submit" disabled={!body.trim()}>
        Add comment
      </button>
      {add.error !== null && <span role="alert">{add.error}</span>}
    </form>
  );
}
