import type { Draft } from '../api';
import { forgetStored, readStored, writeStored } from '../ui/stored';

export interface DraftEdit {
  title: string;
  rest: string;
  fix: string;
}

export type KeptEdit = Omit<DraftEdit, 'fix'> & Partial<Pick<DraftEdit, 'fix'>>;

type EditedDraft = Pick<Draft, 'sessionId' | 'id'>;

const keyOf = (d: EditedDraft) => `review-fox.draftEdit.${d.sessionId}.${d.id}`;

const isKeptEdit = (v: unknown): v is KeptEdit =>
  typeof v === 'object' &&
  v !== null &&
  'title' in v &&
  typeof v.title === 'string' &&
  'rest' in v &&
  typeof v.rest === 'string' &&
  (!('fix' in v) || typeof v.fix === 'string');

const garbledKeptEdit = (): null => null;

export function readKeptEdit(d: EditedDraft): KeptEdit | null {
  const raw = readStored(keyOf(d), 'session');
  if (raw === null) return null;
  try {
    const edit: unknown = JSON.parse(raw);
    return isKeptEdit(edit) ? edit : null;
  } catch {
    return garbledKeptEdit();
  }
}

export const keepEdit = (d: EditedDraft, edit: DraftEdit): void =>
  writeStored(keyOf(d), JSON.stringify(edit), 'session');

export const forgetEdit = (d: EditedDraft): void => forgetStored(keyOf(d), 'session');
