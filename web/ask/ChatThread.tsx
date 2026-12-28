import { Fragment, type JSX, useEffect, useState } from 'react';

import { errorMessage } from '../../shared/errors';
import { Markdown } from '../ui/Markdown';
import { useBlockUnload } from '../ui/useBlockUnload';
import { AgentProgress } from './AgentProgress';
import type { ChatTurns, Turn } from './chatTurns';

export function ChatThread({
  threadKey,
  label,
  placeholder,
  chat,
  autoFocus = false,
  holdText = false,
}: {
  threadKey: string;
  label: string;
  placeholder: string;
  chat: ChatTurns;
  autoFocus?: boolean;
  holdText?: boolean;
}): JSX.Element {
  const { turns, head, loading, loadError, asking } = chat.thread(threadKey);
  const [clearError, setClearError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const busy = asking?.kind === 'loading';
  const { open } = chat;
  useBlockUnload(holdText && text.trim() !== '');

  useEffect(() => open(threadKey), [open, threadKey]);

  const clear = () => {
    setClearError(null);
    chat.clear(threadKey).catch((e: unknown) => setClearError(errorMessage(e)));
  };

  const stop = () => {
    if (asking) setText(asking.question);
    chat.stop(threadKey);
  };

  const shown = asking
    ? [...turns, { role: 'user', text: asking.question, headSha: head } as const]
    : turns;

  return (
    <div className="node-chat">
      <ol className="node-chat-turns" aria-label={`Chat about ${label}`}>
        {shown.map((t, i) => (
          <Fragment key={i}>
            {i > 0 && t.headSha !== shown[i - 1]?.headSha && (
              <li role="separator" aria-label={NEW_COMMITS} className="node-chat-divider">
                {NEW_COMMITS}
              </li>
            )}
            <ChatBubble turn={t} />
          </Fragment>
        ))}
      </ol>
      {loadError !== null && (
        <p role="alert" className="node-chat-error">
          Could not load the chat: {loadError}
        </p>
      )}
      {clearError !== null && (
        <p role="alert" className="node-chat-error">
          Could not clear the chat: {clearError}
        </p>
      )}
      {asking?.kind === 'loading' && (
        <div className="node-chat-progress">
          <AgentProgress step={asking.step} startedAt={asking.startedAt} />
          <button type="button" onClick={stop}>
            Stop
          </button>
        </div>
      )}
      {asking?.kind === 'error' && (
        <div role="alert" className="node-chat-error">
          <p>Could not answer: {asking.message}</p>
          <button type="button" onClick={() => chat.send(threadKey, asking.question)}>
            Retry
          </button>
        </div>
      )}
      <form
        className="node-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          const question = text.trim();
          if (question === '' || busy || loading) return;
          setText('');
          chat.send(threadKey, question);
        }}
      >
        <textarea
          autoFocus={autoFocus}
          aria-label={`Ask about ${label}`}
          placeholder={placeholder}
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={busy || loading || text.trim() === ''}>
          Send
        </button>
        <button type="button" onClick={clear} disabled={busy}>
          Clear
        </button>
      </form>
    </div>
  );
}

function ChatBubble({ turn }: { turn: Turn }) {
  return (
    <li className={`node-chat-turn ${turn.role}`}>
      {turn.role === 'assistant' ? <Markdown>{turn.text}</Markdown> : <p>{turn.text}</p>}
    </li>
  );
}

const NEW_COMMITS = 'New commits since this message';
