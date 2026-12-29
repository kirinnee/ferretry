/**
 * MORE THAN THREE ANSWERS ARE A FORM (the owner's rule, 2026-12-28): one question, pick one, and the arrow of the message box sends it, like every form. Two or three
 * stay buttons at the bottom. Only a ferret's own plain choice: what allows something, a word to type and an answer that opens its own field keep their buttons.
 */
import type { AgendaRound, AgendaRoundReply } from './agenda-round.ts';
import { asksForWords } from './change-words.ts';
import type { FormField } from './form-values.ts';
import { MOST_IN_DOCK } from './plain-answers.ts';

/** The one field; its value is the label of what was picked. */
const PICK = 'pick';

export const pickField = (
  subject: { readonly raiser?: string | undefined; readonly raisedBy?: string | undefined },
  round: AgendaRound | undefined,
): FormField | undefined => {
  if (round?.action.type !== 'choice' || round.request !== undefined || subject.raisedBy !== 'agent') return undefined;
  const { options, recommended } = round.action;
  if (options.length <= MOST_IN_DOCK || options.some(option => asksForWords(subject, option.id))) return undefined;
  // Two answers with one name could not be told apart by it.
  if (new Set(options.map(option => option.label)).size !== options.length) return undefined;
  const pick = options.find(option => option.id === recommended);
  return {
    id: PICK,
    type: 'one',
    label: 'Pick one',
    options: options.map(({ label, detail }) => ({ label, ...(detail === undefined ? {} : { description: detail }) })),
    ...(pick === undefined ? {} : { recommended: [pick.label] }),
  };
};

/** What goes out: the answer that was picked, never a form. */
export const pickedReply = <Reply extends AgendaRoundReply>(
  round: AgendaRound,
  reply: Reply | undefined,
): Reply | Extract<AgendaRoundReply, { readonly type: 'choice' }> | undefined => {
  if (reply?.type !== 'form' || round.action.type !== 'choice') return reply;
  const picked = round.action.options.find(option => option.label === reply.values[PICK]);
  return picked === undefined ? undefined : { type: 'choice', choice: picked.id };
};
