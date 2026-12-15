import { type Dispatch, type JSX, type ReactNode, type SetStateAction, useState } from 'react';

import { Markdown } from '../ui/Markdown';

// A review text box with a Write/Preview switch; Preview shows the text rendered as Markdown.
export function MarkdownField({
  heading,
  label,
  value,
  disabled,
  onChange,
}: {
  heading: ReactNode;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (v: string) => void;
}): JSX.Element {
  const [preview, setPreview] = useState(false);
  return (
    <div className="stack">
      <div className="row">
        <span className="grow">{heading}</span>
        <WriteOrPreview label={label} preview={preview} onPreview={setPreview} />
      </div>
      {preview ? (
        <div className="markdown-preview">
          {value.trim() ? (
            <Markdown>{value}</Markdown>
          ) : (
            <p className="faint">Nothing to preview.</p>
          )}
        </div>
      ) : (
        <textarea
          className="autogrow"
          aria-label={label}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

function WriteOrPreview({
  label,
  preview,
  onPreview,
}: {
  label: string;
  preview: boolean;
  onPreview: Dispatch<SetStateAction<boolean>>;
}) {
  return (
    <span className="segmented">
      <button
        type="button"
        aria-label={`Write ${label}`}
        aria-pressed={!preview}
        onClick={() => onPreview(false)}
      >
        Write
      </button>
      {/* Clicking Preview again goes back to writing. */}
      <button
        type="button"
        aria-label={`Preview ${label}`}
        aria-pressed={preview}
        onClick={() => onPreview((p) => !p)}
      >
        Preview
      </button>
    </span>
  );
}
