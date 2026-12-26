import { type JSX, useEffect, useRef, useState } from 'react';

import { setLeaveAsker } from './useBlockUnload';

export function LeaveQuestion(): JSX.Element | null {
  const [answer, setAnswer] = useState<((leave: boolean) => void) | null>(null);
  const open = useRef<((leave: boolean) => void) | null>(null);
  useEffect(() => {
    setLeaveAsker(
      () =>
        new Promise<boolean>((resolve) => {
          open.current = resolve;
          setAnswer(() => resolve);
        }),
    );
    return () => {
      setLeaveAsker(null);
      open.current?.(false);
    };
  }, []);
  if (!answer) return null;
  const reply = (leave: boolean) => {
    answer(leave);
    setAnswer(null);
  };
  return <Question onReply={reply} />;
}

function Question({ onReply }: { onReply: (leave: boolean) => void }): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    stay.current?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      className="panel modal leave-question stack"
      aria-label="Leave this screen?"
      onCancel={(e) => {
        e.preventDefault();
        onReply(false);
      }}
    >
      <h3>Leave this screen?</h3>
      <p>Text you have not saved will be lost.</p>
      <span className="row">
        <button type="button" className="btn-primary" onClick={() => onReply(true)}>
          Leave
        </button>
        <button type="button" className="btn-subtle" ref={stay} onClick={() => onReply(false)}>
          Stay
        </button>
      </span>
    </dialog>
  );
}
