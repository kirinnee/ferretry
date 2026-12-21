/**
 * WHAT THE OWNER CAN DO WITH ONE ASK, as pure decisions: which asks wait on the owner, which controls an ask gets, and
 * the response each control sends. Nothing here reads a daemon or draws a thing.
 *
 * The same rules `fy ask` applies (`packages/cli/src/lib/commands/ask.ts`): an ask waits on the owner when it is open, not
 * a notice, not parked and not waiting on its ferret (`agendaTurn`). The answer is the response the core route takes
 * (`AgendaResponse`), and the daemon alone decides whether it fits the ask.
 */
import {
  type AgendaActionRequest,
  type AgendaAskOption,
  type AgendaItem,
  type AgendaResponse,
  agendaShape,
  agendaTitle,
  agendaTurn,
  hasOpenTaskAsk,
  hasOwnTitle,
  ownAnswerIsWithFerret,
} from '../../../contract/index.ts';

/** One ask on one ferret's board. */
export interface WaitingAsk {
  readonly ferret: { readonly id: string; readonly name: string };
  readonly item: AgendaItem;
}

/** What an ask is answered with. `elsewhere`: a kind this view does not answer (a form, steps, a review, a card). */
type AskControl =
  | { readonly kind: 'choice'; readonly options: readonly AgendaAskOption[] }
  | { readonly kind: 'permission' }
  | { readonly kind: 'reply' }
  /** A standing recovery task: it asks nothing and cannot approve anything, so the one thing the owner can do is cancel it. */
  | { readonly kind: 'cancel' }
  /** The owner's answer to this ask stands with the ferret (the first answer wins): nothing more to press here. */
  | { readonly kind: 'answered' }
  | { readonly kind: 'elsewhere' };

/** The cards an ask can carry that are answered by their own form, never by a generic answer. */
const hasOwnForm = (item: AgendaItem): boolean =>
  item.input !== undefined ||
  item.copyPlan !== undefined ||
  item.taskPlan !== undefined ||
  item.twoFactorSeed !== undefined ||
  item.signInRuleSuggestion !== undefined ||
  item.phoneApproval !== undefined ||
  item.cards !== undefined;

/**
 * A daemon's standing task that asks nothing and has no steps (a blocked paid call's recovery, V-B35b): its Done is the
 * cancel, sent as the route's bare resolve — exactly `fy ask answer --done`. It carries no approval, so none is drawn.
 */
const isStandingRecovery = (item: AgendaItem): boolean =>
  item.sourceRef?.startsWith('standing:') === true &&
  agendaShape(item) === 'todo' &&
  (item.steps?.length ?? 0) === 0 &&
  !hasOpenTaskAsk(item);

/** The control an ask is answered with: by its shape, and only when its stored ask fits the response that control sends. */
export function controlOf(item: AgendaItem): AskControl {
  if (hasOwnForm(item)) return { kind: 'elsewhere' };
  if (isStandingRecovery(item)) return { kind: 'cancel' };
  const { ask } = item;
  const answerable = (control: AskControl): AskControl =>
    ownAnswerIsWithFerret(item) ? { kind: 'answered' } : control;
  switch (agendaShape(item)) {
    case 'choice':
    case 'yesno':
      return ask?.kind === 'multiple-choice'
        ? answerable({ kind: 'choice', options: ask.options })
        : { kind: 'elsewhere' };
    case 'approval':
      return ask?.kind === 'permission' ? answerable({ kind: 'permission' }) : { kind: 'elsewhere' };
    case 'reply':
      return ask?.kind === 'open-question' ? answerable({ kind: 'reply' }) : { kind: 'elsewhere' };
    default:
      return { kind: 'elsewhere' };
  }
}

/**
 * The words that head a card: the ask's own title WHOLE. An item with no title of its own has only its subject, which
 * `agendaTitle` cuts at 40 characters for a lock screen; a card has the room, and a title cut in the middle hides the
 * only useful words. A subject of several lines is not a title, so it keeps the cut.
 */
export const headingOf = (item: Pick<AgendaItem, 'title' | 'subject'>): string => {
  const subject = item.subject.trim();
  return hasOwnTitle(item) || subject.includes('\n') || subject === '' ? agendaTitle(item) : subject;
};

/**
 * Whether an ask is Conversation's card for a ferret parked on a permission prompt or a harness dialog
 * (`conversation.prompt:p:<kind>:<hash>`, its raise key as the item's `sourceRef` carries it). Both have their own card in
 * that ferret's chat, so the chat's Asks panel leaves this one out; the Inbox and the waiting screen keep it. The key is
 * the whole agreement: Asks, being core, imports nothing of the plugin.
 */
export const isHarnessPromptAsk = (item: Pick<AgendaItem, 'sourceRef'>): boolean =>
  /^standing:[^:]+:conversation\.prompt:p:(?:permission|dialog):/u.test(item.sourceRef ?? '');

/** The asks of one board whose turn is the owner's, newest first. */
export const waitingOn = (ferret: WaitingAsk['ferret'], items: readonly AgendaItem[]): readonly WaitingAsk[] =>
  items.filter(item => agendaTurn(item) === 'owner').map(item => ({ ferret, item }));

/** Newest first: the ask that began waiting last is on top. Ties break on the ferret and id so the order is stable. */
export const newestFirst = (asks: readonly WaitingAsk[]): readonly WaitingAsk[] =>
  [...asks].sort(
    (left, right) =>
      right.item.waitingSince.localeCompare(left.item.waitingSince) ||
      left.ferret.id.localeCompare(right.ferret.id) ||
      left.item.id.localeCompare(right.item.id),
  );

/** The route's body for one answer. The ask's version rides along, so an answer to a question the ferret has since replaced is refused, never applied. */
export const answerBody = (item: AgendaItem, response: AgendaResponse | undefined): AgendaActionRequest => ({
  action: 'resolve',
  id: item.id,
  ...(response === undefined ? {} : { response }),
  ...(item.askVersion === undefined ? {} : { askVersion: item.askVersion }),
});

export const choiceResponse = (option: AgendaAskOption): AgendaResponse => ({
  kind: 'multiple-choice',
  choice: option.label,
});

export const permissionResponse = (decision: 'approve' | 'reject'): AgendaResponse => ({
  kind: 'permission',
  decision,
});

/** The typed words as an answer, or nothing when there are none. */
export const replyResponse = (text: string): AgendaResponse | undefined => {
  const answer = text.trim();
  return answer === '' ? undefined : { kind: 'open-question', answer };
};

/** What an ask IS, in plain words, from the control its kind calls for. The one place a kind becomes a header. */
export const headlineOf = (control: AskControl): string => {
  switch (control.kind) {
    case 'choice':
      return 'Question for you';
    case 'permission':
      return 'Needs your OK';
    case 'reply':
      return 'Waiting for your answer';
    case 'cancel':
      return 'Needs your attention';
    case 'answered':
      return 'You answered this';
    case 'elsewhere':
      return 'Answer it another way';
  }
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const clockOf = (at: Date): string => {
  const hour = at.getHours() % 12 === 0 ? 12 : at.getHours() % 12;
  return `${hour}:${String(at.getMinutes()).padStart(2, '0')} ${at.getHours() < 12 ? 'am' : 'pm'}`;
};

const dayNumber = (at: Date): number => Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000;

/**
 * When an ask began waiting, short: today "7:39 pm", yesterday "Yesterday, 7:39 pm", this year "10 Dec, 7:39 pm",
 * another year "10 Dec 2025". Days are the reader's own calendar days. An unreadable instant gives "".
 */
export const sinceLabel = (instant: string, now: Date): string => {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return '';
  const daysAgo = dayNumber(now) - dayNumber(at);
  if (daysAgo === 0) return clockOf(at);
  if (daysAgo === 1) return `Yesterday, ${clockOf(at)}`;
  const date = `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  return at.getFullYear() === now.getFullYear() ? `${date}, ${clockOf(at)}` : `${date} ${at.getFullYear()}`;
};
