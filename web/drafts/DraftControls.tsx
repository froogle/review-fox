import { type JSX, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { hasFix } from '../../shared/fix';
import type { Draft } from '../api';
import type { DraftsApi, DraftTextEdit } from '../sessionState/draftQueue';
import { type ReviewFocus, useReviewFocus } from '../sessionState/reviewFocus';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { useBlockUnload } from '../ui/useBlockUnload';
import { type DraftEdit, forgetEdit, keepEdit, type KeptEdit, readKeptEdit } from './keptEdit';
import { joinTitle, ReviewBody, splitTitle, SuggestedFix } from './ReviewCard';

export function DraftControls({ draft, drafts }: { draft: Draft; drafts: DraftsApi }): JSX.Element {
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
        fix={draft.suggestedFix}
        kept={kept}
        onEdit={(edit) => keepEdit(draft, edit)}
        onSave={async (change) => {
          await saveAndAccept(draft.id, change);
          close();
        }}
        onClose={close}
      />
    );
  }
  const content = (
    <>
      <ReviewBody text={splitTitle(draft.body).rest} from={draft.id} />
      {hasFix(draft.suggestedFix) && <SuggestedFix fix={draft.suggestedFix} file={draft.file} />}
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

function SecondaryAction({
  draft,
  drafts,
  decide,
}: {
  draft: Draft;
  drafts: DraftsApi;
  decide: ReviewFocus['decide'];
}) {
  if (draft.origin === 'user') return <DeleteAction onDelete={() => drafts.remove(draft.id)} />;
  if (draft.state === 'suggested') {
    return (
      <ActionButton action="discard" onClick={() => decide(draft.id, 'discarded')}>
        Discard
      </ActionButton>
    );
  }
  return <ActionButton onClick={() => decide(draft.id, 'suggested')}>Undo</ActionButton>;
}

function DeleteAction({ onDelete }: { onDelete: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button onClick={() => setAsking(true)}>Delete</button>;
  return (
    <span role="group" aria-label="Delete this draft?" className="row draft-discard">
      <span>Delete this draft?</span>
      <ActionButton className="danger" onClick={onDelete}>
        Delete draft
      </ActionButton>
      <button autoFocus onClick={() => setAsking(false)}>
        Keep
      </button>
    </span>
  );
}

function DraftEditor({
  body,
  fix,
  kept,
  onEdit,
  onSave,
  onClose,
}: {
  body: string;
  fix: string | null;
  kept: KeptEdit | null;
  onEdit: (edit: DraftEdit) => void;
  onSave: (change: DraftTextEdit) => Promise<void>;
  onClose: () => void;
}) {
  const original = splitTitle(body);
  const [title, setTitle] = useState(kept?.title ?? original.title ?? '');
  const [rest, setRest] = useState(kept?.rest ?? original.rest);
  const [openedFix] = useState(fix ?? '');
  const [fixText, setFixText] = useState(kept?.fix ?? openedFix);
  const fixShown = hasFix(openedFix);
  const fixChanged = fixShown && sameLineEnds(fixText) !== sameLineEnds(openedFix);
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const fixId = useId();
  const [openedNow] = useState(kept === null);
  useEffect(() => {
    const b = box.current;
    if (!openedNow || b === null) return;
    b.focus();
    b.setSelectionRange(b.value.length, b.value.length);
  }, [openedNow]);
  const changed =
    title !== (original.title ?? '') ||
    sameLineEnds(rest) !== sameLineEnds(original.rest) ||
    fixChanged;
  useBlockUnload(changed);
  const cancel = () => (changed ? setAsking(true) : onClose());
  const keep = () => {
    setAsking(false);
    box.current?.focus();
  };
  const text = joinTitle(title, rest);
  const typed = { title, rest, fix: fixText };
  const update = (edit: DraftEdit) => {
    setTitle(edit.title);
    setRest(edit.rest);
    setFixText(edit.fix);
    onEdit(edit);
  };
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
          onChange={(e) => update({ ...typed, title: e.target.value })}
        />
      )}
      <textarea
        ref={box}
        className="autogrow"
        aria-label="Edit draft"
        value={rest}
        onChange={(e) => update({ ...typed, rest: e.target.value })}
      />
      {fixShown && (
        <>
          <label htmlFor={fixId} className="draft-editor-fix-label">
            Suggested fix
          </label>
          <textarea
            id={fixId}
            className="autogrow"
            aria-label="Edit suggested fix"
            value={fixText}
            onChange={(e) => update({ ...typed, fix: e.target.value })}
          />
        </>
      )}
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
          <ActionButton
            disabled={!rest.trim()}
            onClick={() =>
              onSave(fixChanged ? { body: text, suggestedFix: fixText } : { body: text })
            }
          >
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
