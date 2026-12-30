/**
 * ONE QUESTION WITH OPTIONS IS ANSWERED BY THE PRESS (the owner, 2026-12-29), however many options it has and also when a ferret wrote it as a form
 * with this one question: nothing is marked first and nothing is sent after. A form that asks more keeps its picks until the message box sends them.
 */
import type { AgendaRound, AgendaRoundReply } from './agenda-round.ts';
import { optionsOf } from './form-values.ts';

/** One option as the page draws it. */
interface OneChoice {
  readonly key: string;
  readonly label: string;
  readonly detail: string | undefined;
  readonly recommended: boolean;
  readonly onPress: () => void;
}

export const oneQuestion = (
  round: AgendaRound | undefined,
):
  | { readonly label: string; readonly choices: (reply: (reply: AgendaRoundReply) => void) => readonly OneChoice[] }
  | undefined => {
  if (round?.action.type !== 'form' || round.action.fields.length !== 1) return undefined;
  const field = round.action.fields[0];
  if (field === undefined || (field.type !== 'one' && field.type !== 'yesno')) return undefined;
  const picks = ([] as readonly string[]).concat(field.recommended ?? []);
  return {
    label: field.label,
    choices: reply =>
      optionsOf(field).map((label, at) => ({
        key: `pick-${String(at)}`,
        label,
        detail: field.options?.find(option => option.label === label)?.description,
        recommended: picks.includes(label),
        onPress: () => reply({ type: 'form', values: { [field.id]: label } }),
      })),
  };
};
