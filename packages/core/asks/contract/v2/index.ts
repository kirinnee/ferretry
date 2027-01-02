/**
 * `@ferretry/core-asks/contract/v2`: AsksApi v2, the one Asks API. The barrel `../index.ts` holds only the agenda snapshot
 * and its helpers (until G1b), and does not re-export this.
 */
export * from './agenda-reply.ts';
export * from './answer-right.ts';
export * from './answers.ts';
export * from './api.ts';
export * from './authority.ts';
export * from './find.ts';
export * from './harness-prompt.ts';
export * from './heavy-answers.ts';
export * from './ids.ts';
export * from './input.ts';
export * from './one-off.ts';
export * from './reconcile-one-off.ts';
export { clipText, unstorablePath, UNSTORABLE_TEXT_MESSAGE } from './text.ts';
export * from './page.ts';
export * from './item-page.ts';
export * from './asked-anew.ts';
export * from './item-talk.ts';
export { NOT_NEEDED, NOTHING_FOLLOWS, tidyItem } from './item-tidy.ts';
export * from './item-words.ts';
export * from './open-beside.ts';
export * from './open-items.ts';
export { whoseMark } from './whose-mark.ts';
export * from './links.ts';
export * from './receipts.ts';
export * from './right-questions.ts';
export { ferretInTitle, idInWords, NOTICE_LINE_LENGTH, NOTICE_TITLE_LENGTH } from './notice-words.ts';
export * from './search.ts';
export * from './sources.ts';
export * from './state.ts';
export * from './task-link.ts';
export * from './requests.ts';
export * from './request-rows.ts';
export * from './told-rows.ts';
export * from './changes.ts';
export * from './topics.ts';
export * from './topic-cards.ts';
export * from './topic-close.ts';
export * from './topic-join.ts';
export * from './item-join.ts';
export * from './topic-groups.ts';
export * from './topic-read.ts';
export * from './questions.ts';

// Snapshot-folder constants plugins still need (A1 decides whether they survive). Re-exported, never copied.
export {
  AgendaFormFieldSchema,
  agendaFormProblems,
  type AgendaFormField,
} from '../snapshot/agenda.ts';
export { ANSWER_ON_ITEM, parseAgendaMessage } from '../snapshot/agenda-message.ts';
export * from './commit-press.ts';
export * from './delivery.ts';
export * from './delivery-text.ts';
export * from './reply-told.ts';
export * from './reply-item.ts';
export {
  type AddedPart,
  type AskedPart,
  cutAddedPart,
  FILE_LIST_HEADING,
  splitFileList,
  withoutOurParts,
} from './reply-part.ts';
export * from './document.ts';

/**
 * Non-API symbols a consumer still reads (the reference grammar, the agenda-context hook, the list snapshot). They live in
 * files the contract keeps; re-exported here so a v2 consumer imports nothing from the barrel. Never copy them.
 */
export {
  ASK_REFERENCE_SIGIL,
  ASK_REFERENCE_SIGIL_CLASS,
  askIdOfTopicReference,
  askReference,
  requireTopicId,
  stripAskReferenceSigil,
  TOPIC_REFERENCE_BODY,
  TOPIC_REFERENCE_SIGIL,
  topicReference,
} from '../snapshot/ask-reference.ts';
export {
  type AgendaBoardContext,
  AgendaContext,
  TOPIC_ACTIVITY_KEYS,
  TopicActivity,
  AgendaModes,
  type AgendaModesSource,
  TopicsLive,
  TopicsModes,
  type TopicsModesSource,
  type TopicsLiveSource,
  type TopicActivitySource,
  type WatchActivitySource,
} from '../context.ts';
export { ownerAsks } from '../owner-asks.ts';
export {
  AGENDA_PUSH_BODY_LENGTH,
  NOTICE_BUZZ_URGENCY,
  askBuzzPath,
  askLineTag,
  buzzBody,
  buzzTitle,
  isRequestAsk,
  oneLine,
  REQUEST_PUSH_BODY,
  AGENDA_PUSH_KIND,
  REQUEST_PUSH_KIND,
  REQUEST_PUSH_TITLE,
  requestBuzzWords,
  ringsAsNotice,
  type BuzzWords,
} from './buzz-words.ts';
export { AGENDA_PUSH_TITLE_LENGTH, AgendaIdSchema, MAX_AGENDA_SUBJECT_LENGTH } from '../snapshot/agenda.ts';
export { clipAtWord } from '../snapshot/agenda-task.ts';
export {
  INPUT_LIST_SUBJECT,
  INPUT_LIST_WHY,
  inputListSubject,
  listedBoard,
  listedItem,
  PLAIN_INPUT_SUBJECT,
} from '../snapshot/agenda-list.ts';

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

// Where a push about an ask opens (the one definition lives in the snapshot file A1 keeps); Accounts' phone-approval push names it.
export { agendaNotificationPath, requestNotificationPath } from '../snapshot/notification-paths.ts';

// What Ferrets' `agenda.context` taker names (the hook's own file stays in the contract folder A1 keeps).
export type { AgendaContextSession, AgendaFerretsContext } from '../context.ts';
export {
  HUNG_ACTS_READ,
  HUNG_KINDS,
  type HungAct,
  HungActSchema,
  type HungKind,
  type HungThing,
  hungThingOf,
  nothingPressed,
  PRESS_FIRST,
  shownNoMore,
  WORDS_FIRST,
} from './hung.ts';
export {
  FerretRequestSchema,
  type FerretRequest,
  FerretRequestsSchema,
  type FerretRequests,
  MOST_ENDS_ASKED,
  MOST_FERRET_REQUESTS,
  type RequestEnds,
  RequestEndsSchema,
  notYourRequest,
  notYourRequests,
  REQUEST_SAID,
  type RequestSaid,
  requestEnd,
  requestEndedByPerson,
  requestSaid,
  SAID_WORDS,
  nameTheFerret,
  type ShownRequest,
  ShownRequestSchema,
  whichRequest,
} from './request-end.ts';
export { clipLines } from './clip-lines.ts';
export { ferretSaysOf } from './ferret-says.ts';
