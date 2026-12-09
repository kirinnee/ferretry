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

// Snapshot-folder constants plugins still need (A1 decides whether they survive). Re-exported, never copied.
export {
  AgendaFormFieldSchema,
  agendaFormProblems,
  type AgendaFormField,
} from '../snapshot/agenda.ts';
export { ASK_REFERENCE_SIGIL, ASK_REFERENCE_SIGIL_CLASS } from '../snapshot/ask-reference.ts';
export { parseAgendaMessage } from '../snapshot/agenda-message.ts';
export * from './delivery.ts';
export * from './owner-chat.ts';

// A fact the v1 barrel owned and that outlives it (A1 deletes the barrel): the ferret-facing Warden notice sentences.
export { FERRET_NOTICE_SENTENCES } from '../ferret-notice.ts';
