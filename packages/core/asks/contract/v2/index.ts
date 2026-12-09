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

// Non-API v1 constants and hook types that plugins still need (the v1 barrel goes in A1). Re-exported, never copied.
export {
  AgendaFormFieldSchema,
  agendaFormProblems,
  type AgendaFormField,
} from '../snapshot/agenda.ts';
export { ASK_REFERENCE_SIGIL, ASK_REFERENCE_SIGIL_CLASS } from '../snapshot/ask-reference.ts';
export { parseAgendaMessage } from '../snapshot/agenda-message.ts';
export {
  ASK_DELIVERY_KEY,
  ASK_OWNER_CHAT_KEY,
  AskDeliveries,
  AskNotTypedError,
  AskOwnerChats,
  type AskComposerState,
  type AskDelivery,
  type AskOwnerChat,
  type AskOwnerChatLookup,
  type AskOwnerChatMessage,
  type AskReceipt,
} from '../index.ts';
