import { type JSX, useState } from 'react';

import type { LineRange } from '../api';
import { where } from '../sessionState/draftQueue';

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
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit(body);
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
    </form>
  );
}
