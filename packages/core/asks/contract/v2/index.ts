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

/**
 * Non-API symbols a consumer still reads (the reference grammar, the agenda-context hook, the list snapshot). They live in
 * files A1 keeps; re-exported here so a v2 consumer imports nothing from the v1 barrel, which goes in A1. Never copy them.
 */
export {
  ASK_REFERENCE_SIGIL,
  ASK_REFERENCE_SIGIL_CLASS,
  askReference,
  stripAskReferenceSigil,
} from '../snapshot/ask-reference.ts';
export { type AgendaBoardContext, AgendaContext } from '../context.ts';
export {
  AgendaListSnapshotSchema as AskListSnapshotSchema,
  type AgendaListSnapshot as AskListSnapshot,
} from '../snapshot/agenda.ts';
