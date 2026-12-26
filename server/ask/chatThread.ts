import type { JSONSchemaType } from 'ajv';

import { outputReader } from '../agents/agentOutput';
import { fenced } from '../agents/fence';
import type { AgentSpec } from '../agents/runner';
import type { Db } from '../infra/db';
import { isObjectOf, isString } from '../infra/json';
import type { Session } from '../sessions/session';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  headSha: string;
  createdAt: string;
}

const answerSchema: JSONSchemaType<{ answer: string }> = {
  type: 'object',
  additionalProperties: false,
  required: ['answer'],
  properties: { answer: { type: 'string', minLength: 1 } },
};

export const chatAnswerSpec: Pick<AgentSpec<{ answer: string }>, 'outputSchema' | 'readOutput'> = {
  outputSchema: answerSchema,
  readOutput: outputReader(isObjectOf<{ answer: string }>({ answer: isString })),
};

const MAX_REPLAYED_CHARS = 30_000;

export function conversation(turns: ChatTurn[]): string {
  const exchanges = turns.flatMap((q, i) => {
    const a = turns[i + 1];
    return q.role === 'user' && a?.role === 'assistant' ? { q: q.text, a: a.text } : [];
  });
  if (exchanges.length === 0) return '';

  let kept = 0;
  let size = 0;
  for (const { q, a } of exchanges.toReversed()) {
    size += q.length + a.length;
    if (size > MAX_REPLAYED_CHARS) break;
    kept++;
  }
  const dropped = exchanges.length - kept;
  const were = dropped === 1 ? 'exchange was' : 'exchanges were';
  const note =
    dropped === 0 ? '' : ` ${dropped} earlier ${were} left out to keep the prompt short.`;
  const replayed = exchanges
    .slice(dropped)
    .map(({ q, a }) => `The reviewer asked:\n\n${q}\n\nYou answered:\n\n${fenced(a)}\n\n`);
  return `The conversation so far, oldest first.${note}\n\n${replayed.join('')}`;
}

export type ChatTable =
  { table: 'node_chats'; key: 'node_id' } | { table: 'draft_chats'; key: 'draft_id' };

export interface ChatThreads {
  save(
    session: Session,
    key: string,
    exchange: { question: string; answer: string },
    now: Date,
  ): void;
  list(sessionId: number, key: string): ChatTurn[];
  clear(sessionId: number, key: string): void;
}

export function chatThreads(db: Db, { table, key }: ChatTable): ChatThreads {
  return {
    save(session, subject, { question, answer }, now) {
      const add = db.prepare(
        `INSERT INTO ${table} (session_id, ${key}, seq, role, text, head_sha, created_at)
         SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ? FROM ${table}
         WHERE session_id = ? AND ${key} = ?`,
      );
      const at = now.toISOString();
      db.transaction(() => {
        for (const [role, text] of [
          ['user', question],
          ['assistant', answer],
        ])
          add.run(session.id, subject, role, text, session.headSha, at, session.id, subject);
      })();
    },

    list(sessionId, subject) {
      return db
        .prepare<[number, string], ChatTurn>(
          `SELECT role, text, head_sha AS headSha, created_at AS createdAt FROM ${table}
           WHERE session_id = ? AND ${key} = ? ORDER BY seq`,
        )
        .all(sessionId, subject);
    },

    clear(sessionId, subject) {
      db.prepare(`DELETE FROM ${table} WHERE session_id = ? AND ${key} = ?`).run(
        sessionId,
        subject,
      );
    },
  };
}
