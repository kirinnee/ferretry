/**
 * WHAT ANSWERING AN ASK MEANS (G1), as pure decisions: an ask's kind decides which answers it offers, and each answer is
 * the one request body the daemon's existing answer route takes (`POST /v1/ferrets/:ferretId/agenda`, or the machine's own
 * `POST /v1/machine/agenda` for an ask about the machine itself). Nothing here sends: the outbox does, under one request id.
 *
 * | kind                     | answers                                                       |
 * | ------------------------ | ------------------------------------------------------------- |
 * | task                     | Done · Need more info                                         |
 * | yesno                    | Yes · No                                                      |
 * | permission               | Approve · Reject                                              |
 * | choice                   | one button per option                                         |
 * | review                   | Good · Not good (needs the reply: it IS the clarification)    |
 * | notice                   | Got it                                                        |
 * | reply · form             | the owner's words (a form's fields are not on the ask: its words answer it) |
 * | input                    | none here: only its owner's input form takes a value (never typed into a generic answer) |
 *
 * Every ask can also be skipped (dismissed) or snoozed, and a typed note travels with whichever answer is given.
 */

import { formWords } from '@ferretry/core-asks/contract';
import { ferretsOfAsk, MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract/v2';
import type { AskFull, AskRow } from '../../contract/index.ts';
import type { FormField, FormReply } from './form-values.ts';

/** The response an answer carries (the daemon's `AgendaResponse` shapes this half uses). */
type AnswerResponse =
  | { readonly kind: 'permission'; readonly decision: 'approve' | 'reject' }
  | { readonly kind: 'multiple-choice'; readonly choice: string }
  | { readonly kind: 'answer-review'; readonly verdict: 'good' }
  | { readonly kind: 'answer-review'; readonly verdict: 'clarify'; readonly clarification: string }
  | { readonly kind: 'open-question'; readonly answer: string };

/** The one body of an answer request. `askVersion` makes the daemon refuse an answer to an ask the ferret has since replaced. */
export type AnswerBody =
  | {
      readonly action: 'resolve';
      readonly id: string;
      readonly note?: string;
      readonly response?: AnswerResponse;
      readonly askVersion?: number;
    }
  | { readonly action: 'dismiss'; readonly id: string; readonly note?: string; readonly askVersion?: number }
  | { readonly action: 'needs-info'; readonly id: string; readonly note?: string }
  | { readonly action: 'snooze'; readonly id: string; readonly until: string }
  | { readonly action: 'unsnooze'; readonly id: string };

/** One answer the screen offers: its words, and how it is sent. */
export interface AskAnswer {
  readonly key: string;
  readonly label: string;
  /** The most important answer of the ask: drawn as the primary button. */
  readonly primary: boolean;
  /** It cannot be sent without the owner's words (a Not good, a reply). */
  readonly needsText: boolean;
  /** The request body for this answer, with the owner's words (`text`, may be empty). */
  readonly body: (text: string) => AnswerBody;
}

type AnswerSource = Pick<AskRow, 'id' | 'type' | 'from' | 'about' | 'told'> & {
  readonly options?: AskFull['options'];
  readonly version?: number;
};

const note = (text: string): { readonly note?: string } => (text.trim() === '' ? {} : { note: text.trim() });

/** The ask's version when the screen read it whole, so a replaced ask refuses the answer instead of taking it. */
const versioned = (source: AnswerSource): { readonly askVersion?: number } =>
  source.version === undefined ? {} : { askVersion: source.version };

/** Whether the ask is about the machine itself (no ferret raised it): its answers go to the machine agenda route. */
export const isMachineAsk = (source: Pick<AskRow, 'from' | 'about'>): boolean =>
  source.from === undefined && source.about.kind === 'machine';

/**
 * WHICH FERRET an ask is from: the one it names in `from`, else the one it is ABOUT, else the one in whose chat it stands (what a watch or a loop asks about
 * a task); `undefined` for the machine's own. A part of the daemon that raises an ask for a ferret (Vault, for every password and secret) often says only
 * whom it is about.
 */
export const ferretOf = (source: Pick<AskRow, 'from' | 'about' | 'chat'>): string | undefined =>
  ferretsOfAsk(source)[0];

/** The board an ask's answer is sent to: its ferret's ({@link ferretOf}), or the machine's own reserved id. */
export const boardOf = (source: Pick<AskRow, 'from' | 'about' | 'chat'>): string =>
  ferretOf(source) ?? MACHINE_AGENDA_ID;

const resolveWith =
  (source: AnswerSource, response: AnswerResponse | undefined) =>
  (text: string): AnswerBody => ({
    action: 'resolve',
    id: source.id,
    ...note(text),
    ...(response === undefined || isMachineAsk(source) ? {} : { response }),
    ...(isMachineAsk(source) ? {} : versioned(source)),
  });

const answer = (
  key: string,
  label: string,
  primary: boolean,
  needsText: boolean,
  body: AskAnswer['body'],
): AskAnswer => ({ key, label, primary, needsText, body });

/** The choice of the item (`itemOfAsk`) that this answer presses. */
export const choicePressed = ({ key, label }: Pick<AskAnswer, 'key' | 'label'>): string =>
  key.startsWith('choice-') ? label : key;

/** The answers an ask offers, most important first. A machine's own ask takes only Got it / Done. */
export const askAnswers = (source: AnswerSource): readonly AskAnswer[] => {
  const resolve = (key: string, label: string, primary: boolean, response?: AnswerResponse): AskAnswer =>
    answer(key, label, primary, false, resolveWith(source, response));
  // An agenda (or a topic) is answered in its own round, read from its own route: no generic answer stands for it, whoever raised it.
  if (source.type === 'agenda' || source.type === 'topic') return [];
  // A notice that only tells has nothing to press: it goes once it was seen.
  if (source.told === true) return [];
  if (isMachineAsk(source)) return [resolve('done', source.type === 'notice' ? 'Got it' : 'Done', true)];
  switch (source.type) {
    case 'notice':
      return [resolve('got-it', 'Got it', true)];
    case 'yesno':
      return [
        resolve('yes', 'Yes', true, { kind: 'multiple-choice', choice: 'Yes' }),
        resolve('no', 'No', false, { kind: 'multiple-choice', choice: 'No' }),
      ];
    case 'permission':
      return [
        resolve('approve', 'Approve', true, { kind: 'permission', decision: 'approve' }),
        resolve('reject', 'Reject', false, { kind: 'permission', decision: 'reject' }),
      ];
    case 'choice':
      return (source.options ?? []).map((option, index) =>
        resolve(`choice-${index}`, option.label, index === 0, { kind: 'multiple-choice', choice: option.label }),
      );
    case 'review':
      return [
        resolve('good', 'Good', true, { kind: 'answer-review', verdict: 'good' }),
        answer('not-good', 'Not good', false, true, text => ({
          action: 'resolve',
          id: source.id,
          response: { kind: 'answer-review', verdict: 'clarify', clarification: text.trim() },
          ...versioned(source),
        })),
      ];
    // A secret prompt is answered ONLY in its owner's input form: no answer in words here, so with the owner absent it fails closed.
    case 'input':
      return [];
    case 'reply':
    case 'form':
      return [
        answer('reply', 'Send', true, true, text => ({
          action: 'resolve',
          id: source.id,
          response: { kind: 'open-question', answer: text.trim() },
          ...versioned(source),
        })),
      ];
    default:
      return [
        resolve('done', 'Done', true),
        answer('needs-info', 'Need more info', false, false, text => ({
          action: 'needs-info',
          id: source.id,
          ...note(text),
        })),
      ];
  }
};

/**
 * The only kind of ask whose description plugins may change on screen: a notice (open or closed). Every other kind (a question,
 * an option, a permission, a plan, a review, an input, a reply, a form, or one this app does not know) is drawn as written.
 */
export const descriptionTextTarget = (type: string): 'agenda-text' | undefined =>
  type === 'notice' ? 'agenda-text' : undefined;

/** Whether a body carries the owner's words: a note, or any response (an answer to a prompt is its words). */
export const carriesWords = (body: AnswerBody): boolean =>
  (body.action === 'resolve' && (body.note !== undefined || body.response !== undefined)) ||
  (body.action === 'dismiss' && body.note !== undefined);

/** The longest answer in words the machine takes (`MAX_WHY` of Asks' input contract). */
export const FORM_ANSWER_LIMIT = 2_048;

/**
 * An older form answered on its page, as WORDS (older ids like `1` or `Region-a` are legal and the store's answer takes only a small id
 * alphabet): the numbered lines `formWords` makes, every field in order with `(skipped)` for the rest, then the typed words after an
 * empty line. Over the machine's cap nothing is sent: it says by how much, and never cuts.
 */
export const formAnswer = (
  source: AnswerSource,
  fields: readonly FormField[],
  reply: FormReply,
  text = '',
): { readonly body: AnswerBody } | { readonly over: number } => {
  const answers = Object.entries(reply.values).map(([id, picked]) => ({
    id,
    picked: typeof picked === 'string' ? picked : [...picked],
  }));
  const typed = text.trim();
  const words = [formWords(fields as never, answers), typed].filter(part => part !== '').join('\n\n');
  if (words.length > FORM_ANSWER_LIMIT) return { over: words.length - FORM_ANSWER_LIMIT };
  return {
    body: {
      action: 'resolve',
      id: source.id,
      response: { kind: 'open-question', answer: words },
      ...versioned(source),
    },
  };
};

/** Not needed: close it unanswered. (Skip sends nothing: the item stays open.) */
export const notNeededBody = (source: AnswerSource, text = ''): AnswerBody => ({
  action: 'dismiss',
  id: source.id,
  ...note(text),
  ...(isMachineAsk(source) ? {} : versioned(source)),
});

/** Snooze until a time still ahead, or bring it back (`until: null`). */
export const snoozeBody = (source: Pick<AnswerSource, 'id'>, until: string | null): AnswerBody =>
  until === null ? { action: 'unsnooze', id: source.id } : { action: 'snooze', id: source.id, until };
