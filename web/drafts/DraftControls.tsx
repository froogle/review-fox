import { type JSX, type ReactNode, useEffect, useRef, useState } from 'react';

import type { Draft } from '../api';
import type { DraftsApi } from '../sessionState/draftQueue';
import { type ReviewFocus, useReviewFocus } from '../sessionState/reviewFocus';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { useBlockUnload } from '../ui/useBlockUnload';
import { type DraftEdit, forgetEdit, keepEdit, readKeptEdit } from './keptEdit';
import { joinTitle, ReviewBody, splitTitle, SuggestedFix } from './ReviewCard';

export function DraftControls({
  draft,
  drafts,
  inCodeView = false,
}: {
  draft: Draft;
  drafts: DraftsApi;
  inCodeView?: boolean;
}): JSX.Element {
  const [kept, setKept] = useState(() => readKeptEdit(draft));
  const [editing, setEditing] = useState(kept !== null);
  const { decide, saveAndAccept } = useReviewFocus();
  const close = () => {
    forgetEdit(draft);
    setKept(null);
    setEditing(false);
  };
  if (editing && draft.state !== 'posted' && draft.state !== 'suppressed') {
    return (
      <DraftEditor
        body={draft.body}
        kept={kept}
        inCodeView={inCodeView}
        onEdit={(edit) => keepEdit(draft, edit)}
        onSave={async (body) => {
          await saveAndAccept(draft.id, body);
          close();
        }}
        onClose={close}
      />
    );
  }
  const content = (
    <>
      <ReviewBody text={splitTitle(draft.body).rest} from={draft.id} />
      {draft.suggestedFix !== null && draft.suggestedFix !== '' && (
        <SuggestedFix fix={draft.suggestedFix} file={draft.file} />
      )}
    </>
  );
  if (draft.state === 'posted') return content;
  if (draft.state === 'suppressed')
    return (
      <>
        {content}
        <div className="review-card-actions">
          {draft.dismissedBefore ? (
            <span className="muted">Dismissed before</span>
          ) : (
            <ActionButton onClick={() => drafts.restore(draft.id)}>Restore</ActionButton>
          )}
        </div>
      </>
    );
  return (
    <>
      {content}
      <div className="review-card-actions">
        {draft.state === 'suggested' && (
          <ActionButton
            className="btn-primary"
            action="accept"
            onClick={() => decide(draft.id, 'accepted')}
          >
            Accept
          </ActionButton>
        )}
        <span className="review-card-secondary">
          <button onClick={() => setEditing(true)}>Edit</button>
          <SecondaryAction draft={draft} drafts={drafts} decide={decide} />
        </span>
      </div>
    </>
  );
}

// Beside Edit: Delete for your own draft, Discard for a suggestion, Undo for a decided one.
function SecondaryAction({
  draft,
  drafts,
  decide,
}: {
  draft: Draft;
  drafts: DraftsApi;
  decide: ReviewFocus['decide'];
}) {
  if (draft.origin === 'user') {
    return <ActionButton onClick={() => drafts.remove(draft.id)}>Delete</ActionButton>;
  }
  if (draft.state === 'suggested') {
    return (
      <ActionButton action="discard" onClick={() => decide(draft.id, 'discarded')}>
        Discard
      </ActionButton>
    );
  }
  return <ActionButton onClick={() => decide(draft.id, 'suggested')}>Undo</ActionButton>;
}

function DraftEditor({
  body,
  kept,
  inCodeView,
  onEdit,
  onSave,
  onClose,
}: {
  body: string;
  kept: DraftEdit | null;
  inCodeView: boolean;
  onEdit: (edit: DraftEdit) => void;
  onSave: (body: string) => Promise<void>;
  onClose: () => void;
}) {
  const original = splitTitle(body);
  const [opened] = useState({
    title: kept?.title ?? original.title ?? '',
    rest: kept?.rest ?? original.rest,
  });
  const [title, setTitle] = useState(opened.title);
  const [rest, setRest] = useState(opened.rest);
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const [openedNow] = useState(kept === null);
  useEffect(() => {
    const b = box.current;
    if (!openedNow || b === null) return;
    b.focus();
    b.setSelectionRange(b.value.length, b.value.length);
  }, [openedNow]);
  const differsFrom = (from: DraftEdit) =>
    title !== from.title || sameLineEnds(rest) !== sameLineEnds(from.rest);
  const changed = differsFrom({ title: original.title ?? '', rest: original.rest });
  useBlockUnload(inCodeView ? differsFrom(opened) : changed, { survivesViewChange: !inCodeView });
  const cancel = () => (changed ? setAsking(true) : onClose());
  const keep = () => {
    setAsking(false);
    box.current?.focus();
  };
  const text = joinTitle(title, rest);
  return (
    <div
      className="stack draft-editor"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        if (asking) keep();
        else cancel();
      }}
    >
      {original.title !== null && (
        <input
          aria-label="Draft title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            onEdit({ title: e.target.value, rest });
          }}
        />
      )}
      <textarea
        ref={box}
        className="autogrow"
        aria-label="Edit draft"
        value={rest}
        onChange={(e) => {
          setRest(e.target.value);
          onEdit({ title, rest: e.target.value });
        }}
      />
      {asking ? (
        <div role="group" aria-label="Throw away your edits?" className="row draft-discard">
          <span>Throw away your edits?</span>
          <button className="danger" autoFocus onClick={onClose}>
            Throw away edits
          </button>
          <button onClick={keep}>Keep editing</button>
        </div>
      ) : (
        <span className="row draft-editor-actions">
          <ActionButton disabled={!rest.trim()} onClick={() => onSave(text)}>
            Save
          </ActionButton>
          <button onClick={cancel}>Cancel</button>
        </span>
      )}
    </div>
  );
}

const sameLineEnds = (text: string) => text.replaceAll('\r\n', '\n');

function ActionButton({
  onClick,
  disabled = false,
  className,
  action,
  children,
}: {
  onClick: () => Promise<void>;
  disabled?: boolean;
  className?: string;
  action?: string;
  children: ReactNode;
}) {
  const { pending, error, run } = useAction(onClick);
  return (
    <>
      <button
        className={className}
        data-action={action}
        disabled={disabled || pending}
        onClick={() => void run()}
      >
        {pending && <Spinner />}
        {children}
      </button>
      {error !== null && <span role="alert">{error}</span>}
    </>
  );
}
