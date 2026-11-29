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
  agendaTurn,
  hasOpenTaskAsk,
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
