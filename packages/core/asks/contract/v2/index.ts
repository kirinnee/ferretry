/**
 * `@ferretry/core-asks/contract/v2`: AsksApi v2. Sits beside v1 until A1 deletes v1 (the barrel `../index.ts` does not
 * re-export it, so nothing reads both by accident).
 */
export * from './answers.ts';
export * from './api.ts';
export * from './authority.ts';
export * from './find.ts';
export * from './ids.ts';
export * from './input.ts';
export * from './page.ts';
export * from './receipts.ts';
export * from './sources.ts';

// Non-API definitions the consumers still read (the v1 barrel goes in A1). Re-exported from the files OUTSIDE the barrel, never copied.
export {
  ASK_REFERENCE_SIGIL,
  ASK_REFERENCE_SIGIL_CLASS,
  askReference,
  stripAskReferenceSigil,
} from '../snapshot/ask-reference.ts';
export { type AgendaBoardContext, AgendaContext } from '../context.ts';
export { ownerAsks } from '../owner-asks.ts';
export { parseAgendaMessage } from '../snapshot/agenda-message.ts';
export {
  MISSING_REQUEST_ID,
  REQUEST_ID_HEADER,
  REQUEST_ID_REUSED,
  RequestIdSchema,
  requestPrincipal,
} from '../request-id.ts';
export {
  AGENDA_PUSH_BODY_LENGTH,
  agendaAskBuzzTag,
  askBuzzPath,
  buzzBody,
  buzzTitle,
  oneLine,
  type BuzzWords,
} from './buzz-words.ts';
export { AGENDA_PUSH_TITLE_LENGTH, AgendaIdSchema, MAX_AGENDA_SUBJECT_LENGTH } from '../snapshot/agenda.ts';
export { clipAtWord } from '../snapshot/agenda-task.ts';
export { INPUT_LIST_SUBJECT, INPUT_LIST_WHY, listedItem, listedBoard } from '../snapshot/agenda-list.ts';

// G1 DEBT: the v4 per-ferret agenda snapshot, under the names the board app and Agenda read it by. It is v1 data (not v2), so
// it is not moved into v2: G1 deletes these lines with the snapshot. Kept on their own lines so another PR's edit above merges cleanly.
export {
  AgendaItemSchema as AskItemSchema,
  AgendaListSnapshotSchema as AskListSnapshotSchema,
  type AgendaItem as AskItem,
  type AgendaListSnapshot as AskListSnapshot,
} from '../snapshot/agenda.ts';

// A fact the v1 barrel owned and that outlives it (A1 deletes the barrel): the ferret-facing Warden notice sentences.
export { FERRET_NOTICE_SENTENCES } from '../ferret-notice.ts';
