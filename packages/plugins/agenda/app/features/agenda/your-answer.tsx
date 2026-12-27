/**
 * "YOUR ANSWER", the first card of a CLOSED item (natalie's drawing, 2026-12-26): the name and the time of the answer on one line, the QUESTION under it, whole and
 * muted, and where a program asked (a permission, a merge, a push, a Request) its facts word for word, then the ANSWER, larger. An item closed without an answer
 * says "Closed without an answer" and keeps the rest. A form's answers stand one line a question, as the form asked them.
 */
import type { AgendaRound } from '../../lib/agenda-round.ts';
import { WorkProse } from '../../shell.ts';
import { takenOf } from './unsent-words.tsx';
import './given-answers.css';

interface Reply {
  readonly at?: string;
  readonly answer?: { readonly choice?: string; readonly text?: string; readonly values?: unknown };
}

/** The option's label even if the machine kept its id. */
const labelOf = (
  round: AgendaRound,
  id: string,
  options: readonly { readonly id?: unknown; readonly label?: unknown }[],
): string => {
  const hit = options.find(option => option.id === id);
  return typeof hit?.label === 'string' ? hit.label : id;
};

const wordsOfValue = (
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

const when = (at: string | undefined): string | undefined => {
  if (at === undefined) return undefined;
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? undefined
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

export interface YourAnswerProps {
  readonly round: AgendaRound;
  /** "You answered", "Answered by <name>"…: who gave it. */
  readonly lead: string;
  /** What was asked, in the words the open item had. */
  readonly question: string | undefined;
  /** What a program wrote about what it asked (command, folder, repository, number), word for word. */
  readonly facts: string | undefined;
}

export function YourAnswer({ round, lead, question, facts }: YourAnswerProps) {
  const reply = (round.agenda.rounds.at(-1) as { readonly reply?: Reply } | undefined)?.reply;
  const answer = reply?.answer;
  const action = round.action;
  const lines: { readonly key: string; readonly ask?: string; readonly words: string }[] = [];
  if (action.type === 'form') {
    const taken = takenOf(round);
    for (const field of action.fields) {
      const words = wordsOfValue(
        taken[field.id],
        'options' in field && Array.isArray(field.options) ? field.options : [],
      );
      if (words !== undefined) lines.push({ key: field.id, ask: field.label, words });
    }
  } else if (answer?.choice !== undefined) {
    lines.push({
      key: 'choice',
      words: labelOf(round, answer.choice, action.type === 'choice' ? action.options : []),
    });
  }
  if (answer?.text !== undefined && action.type !== 'form') lines.push({ key: 'text', words: answer.text });
  const answered = lines.length > 0;
  const time = when(reply?.at);
  const name = answered ? 'Your answer' : 'Closed without an answer';
  return (
    <section aria-label={name} className="fy-your-answer" data-ask-given="" data-ask-part="yours">
      <div className="fy-your-answer__head">
        <h2 className="fy-ask-part__label">{name}</h2>
        {time === undefined ? null : <time className="fy-your-answer__time">{time}</time>}
      </div>
      {question === undefined ? null : (
        <div className="fy-your-answer__question" data-ask-part="needed">
          <WorkProse docKey={`agenda:${round.id}:asked`} text={question} />
        </div>
      )}
      {facts === undefined ? null : (
        <div className="fy-your-answer__facts" data-ask-facts="">
          <WorkProse docKey={`agenda:${round.id}:asked-facts`} text={facts} />
        </div>
      )}
      {lines.map(line => (
        <div className="fy-your-answer__line" data-ask-given-line="" key={line.key}>
          {line.ask === undefined ? null : <p className="fy-given__ask">{line.ask}</p>}
          <p className="fy-your-answer__text">
            {lead}: {line.words}
          </p>
        </div>
      ))}
    </section>
  );
}
