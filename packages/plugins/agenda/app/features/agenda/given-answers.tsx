/**
 * WHICH ANSWER COUNTS: a form that is closed (answered on another device, or by this one) shows, under each question, what the machine took —
 * "You answered: Blue" — as a long form's section does. Without it the page said only "Answered" and the answer that counts was nowhere.
 * Only what the machine itself carries for the closed round is drawn; a question nobody answered says nothing.
 */
import type { AgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useAnsweredLead } from './answered-by.ts';
import { takenOf } from './unsent-words.tsx';
import './given-answers.css';

/** What the machine took, in words: the option's LABEL even if the machine kept its id; nothing for an empty answer. */
const wordsOf = (
  value: unknown,
  options: readonly { readonly id?: unknown; readonly label?: unknown }[],
): string | undefined => {
  const named = (each: unknown): string => {
    const hit = options.find(option => option.id === each);
    return typeof hit?.label === 'string' ? hit.label : String(each);
  };
  if (typeof value === 'string') return value.trim() === '' ? undefined : named(value.trim());
  if (Array.isArray(value)) {
    const joined = value.map(named).join(', ');
    return joined === '' ? undefined : joined;
  }
  return undefined;
};

export function GivenAnswers({ round, runtime }: { readonly round: AgendaRound; readonly runtime: AgendaRuntime }) {
  const lead = useAnsweredLead(runtime, round);
  if (round.action.type !== 'form') return null;
  const taken = takenOf(round);
  const lines = round.action.fields.flatMap(field => {
    const answer = wordsOf(taken[field.id], 'options' in field && Array.isArray(field.options) ? field.options : []);
    return answer === undefined ? [] : [{ id: field.id, label: field.label, answer }];
  });
  if (lines.length === 0) return null;
  return (
    <section aria-label="Your answer" className="fy-given" data-ask-given="">
      {lines.map(line => (
        <div className="fy-given__line" data-ask-given-line="" key={line.id}>
          <p className="fy-given__ask">{line.label}</p>
          <p className="fy-given__text">{lead}: {line.answer}</p>
        </div>
      ))}
    </section>
  );
}
