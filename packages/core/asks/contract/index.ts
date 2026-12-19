/**
 * `@ferretry/core-asks/contract`: what is left of the v1 contract once the v4 engine is gone (A1b-2). It is THIN on
 * purpose: the agenda snapshot (the wire shapes the Agenda app and the daemon's routes still share until G1b removes
 * them) and the pure helpers around it. AsksApi lives in `./v2` and is imported from there; nothing of v1's API (the
 * port, the source hook, the answer and change events, the draft and answer schemas) is here, and
 * `tests/unit/contract-barrel.test.ts` fails if one comes back.
 */
export * from './buzz-words.ts';
export * from './context.ts';
export * from './ferret-notice.ts';
export * from './snapshot/account-ids.ts';
export * from './snapshot/agenda.ts';
export * from './snapshot/agenda-task-asks.ts';
export * from './snapshot/agenda-task.ts';
export * from './snapshot/agenda-form.ts';
export * from './snapshot/agenda-gate-wording.ts';
export * from './snapshot/agenda-gate.ts';
export * from './snapshot/agenda-list.ts';
export * from './snapshot/agenda-message.ts';
export * from './snapshot/agenda-shape.ts';
export * from './snapshot/agenda-stage.ts';
export * from './snapshot/agenda-state.ts';
export * from './snapshot/agenda-tabs.ts';
export * from './snapshot/agenda-versions.ts';
export * from './snapshot/notification-paths.ts';
export * from './snapshot/ask-reference.ts';
export * from './snapshot/board-refs.ts';
export * from './snapshot/plain-label.ts';
export * from './snapshot/sha256.ts';

/** Complete boards, including parked items, owner answers, card asks and conversation. */
export {
  AgendaItemSchema as AskItemSchema,
  AgendaSnapshotSchema as AskBoardSnapshotSchema,
  AgendaListSnapshotSchema as AskListSnapshotSchema,
  type AgendaItem as AskItem,
  type AgendaSnapshot as AskBoardSnapshot,
  type AgendaListSnapshot as AskListSnapshot,
} from './snapshot/agenda.ts';

// The delivery hook (`ask.delivery`) lives in v2; re-exported from there, never copied.
export * from './v2/delivery.ts';
export * from './v2/document.ts';

/** The pure detector the turn-end check reads a reply with (Agenda's nudge): Asks owns the rule, a consumer reads it here. */
export * from './owner-asks.ts';
export * from './once-call.ts';
