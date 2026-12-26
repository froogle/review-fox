import { createContext, useContext } from 'react';

import type { Session } from '../api';

type SessionWords = Record<
  | 'publish'
  | 'published'
  | 'draftsGo'
  | 'change'
  | 'touch'
  | 'changedFiles'
  | 'unchanged'
  | 'newWork'
  | 'large'
  | 'draftNote',
  string
>;

function sessionWords(kind: Session['kind']): SessionWords {
  return kind === 'local'
    ? {
        publish: 'export',
        published: 'exported',
        draftsGo: 'will go in the exported review. Nobody sees them until you share it.',
        change: 'these changes',
        touch: 'these changes touch',
        changedFiles: 'the changed files',
        unchanged: 'Not in your changes',
        newWork: 'the refreshed snapshot',
        large: 'Large change',
        draftNote: 'Nothing leaves review-fox until you export the review.',
      }
    : {
        publish: 'post',
        published: 'posted',
        draftsGo: 'will be posted',
        change: 'this PR',
        touch: 'this PR touches',
        changedFiles: 'this PR’s changed files',
        unchanged: 'Unchanged in this PR',
        newWork: 'the new commits',
        large: 'Large PR',
        draftNote: 'Nothing goes to GitHub until you post the review.',
      };
}

const SessionKind = createContext<Session['kind']>('pr');
export const SessionKindProvider = SessionKind.Provider;
export const useSessionWords = (): SessionWords => sessionWords(useContext(SessionKind));

export function sessionTitle(s: Session): string {
  if (s.kind === 'pr') return `#${s.prNumber} ${s.title}`;
  return s.baseRef === null || s.title === `Local changes on ${s.baseRef}`
    ? s.title
    : `${s.title} against ${s.baseRef}`;
}

// A commit as the UI shows it: the first 7 characters.
export const shortSha = (sha: string): string => sha.slice(0, 7);
