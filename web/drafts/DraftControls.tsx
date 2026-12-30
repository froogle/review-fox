import { type JSX, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { hasFix } from '../../shared/fix';
import type { Draft } from '../api';
import { type DraftEdit, useDraftEdit } from '../sessionState/draftEdits';
import type { DraftsApi, DraftTextEdit } from '../sessionState/draftQueue';
import { type ReviewFocus, useReviewFocus } from '../sessionState/reviewFocus';
import { Spinner } from '../ui/Spinner';
import { useAction } from '../ui/useAction';
import { joinTitle, splitTitle, SuggestedFix } from './commentParts';
import { ReviewBody } from './ReviewCard';

export function DraftControls({ draft, drafts }: { draft: Draft; drafts: DraftsApi }): JSX.Element {
  const { kept, keep } = useDraftEdit(draft);
  const [editing, setEditing] = useState(false);
  const { decide, saveAndAccept } = useReviewFocus();
  const close = () => {
    keep(null);
    setEditing(false);
  };
  if ((editing || kept !== null) && draft.state !== 'posted' && draft.state !== 'suppressed') {
    return (
      <DraftEditor
        body={draft.body}
        fix={draft.suggestedFix}
        kept={kept}
        onEdit={(edit) => {
          keep(edit);
          setEditing(true);
        }}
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
            {draft.followUp === null ? 'Accept' : 'Add to review'}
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
  kept: DraftEdit | null;
  onEdit: (edit: DraftEdit | null) => void;
  onSave: (change: DraftTextEdit) => Promise<void>;
  onClose: () => void;
}) {
  const original = splitTitle(body);
  const title = kept?.title ?? original.title ?? '';
  const rest = kept?.rest ?? original.rest;
  const [openedFix] = useState(fix ?? '');
  const fixText = kept?.fix ?? openedFix;
  const fixShown = hasFix(openedFix);
  const fixDiffers = (to: string) => fixShown && sameLineEnds(to) !== sameLineEnds(openedFix);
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
  const differs = (edit: DraftEdit) =>
    edit.title !== (original.title ?? '') ||
    sameLineEnds(edit.rest) !== sameLineEnds(original.rest) ||
    fixDiffers(edit.fix ?? openedFix);
  const typed = { title, rest, fix: fixText };
  const edit = (to: Partial<DraftEdit>) => {
    const next = { ...typed, ...to };
    onEdit(differs(next) ? next : null);
  };
  const stale = kept !== null && !differs(kept);
  useEffect(() => {
    if (stale) onEdit(null);
  }, [stale, onEdit]);
  const changed = kept !== null && !stale;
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
          onChange={(e) => edit({ title: e.target.value })}
        />
      )}
      <textarea
        ref={box}
        className="autogrow"
        aria-label="Edit draft"
        value={rest}
        onChange={(e) => edit({ rest: e.target.value })}
      />
      {fixShown && (
        <>
          <label htmlFor={fixId} className="draft-editor-fix-label">
            Suggested fix
          </label>
          <span id={`${fixId}-hint`} className="muted draft-editor-fix-hint">
            Only the code that replaces the flagged lines. Put advice in the comment.
          </span>
          <textarea
            id={fixId}
            className="autogrow"
            aria-label="Edit suggested fix"
            aria-describedby={`${fixId}-hint`}
            value={fixText}
            onChange={(e) => edit({ fix: e.target.value })}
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
              onSave(fixDiffers(fixText) ? { body: text, suggestedFix: fixText } : { body: text })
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
