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
// Facts the v1 barrel owned and that outlive it (A1 deletes the barrel): the ferret-facing Warden notice sentences and
// the machine agenda's board id.
export { FERRET_NOTICE_SENTENCES } from '../ferret-notice.ts';
export { MACHINE_AGENDA_ID } from '../snapshot/agenda.ts';
