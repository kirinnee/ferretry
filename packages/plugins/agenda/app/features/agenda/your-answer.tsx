/**
 * "YOUR ANSWER", the first card of a CLOSED item (natalie's drawing, 2026-12-26): the name and the time of the answer on one line, the QUESTION under it, whole and
 * muted, and where a program asked (a permission, a merge, a push, a Request) its facts word for word, then the ANSWER, larger. Whether it was answered comes from the
 * RECORD (a reply that is no dismissal), never from how many words there are: a pressed Got it, a finished to-do and a form sent empty are answers, and say what was pressed.
 * An item closed without a reply, or put away, says "Closed without an answer" and keeps the rest. A form's answers stand one line a question, its words beside them
 * under them. Where a lead or Warden answered for the owner the name is "The answer". Times are the reader's own.
 */
import { viewerMoment } from '@ferretry/app';
import { OUTCOME_REASONS } from '@ferretry/core-asks/contract/v2';
import type { AskFull } from '../../../contract/index.ts';
import { closedWord } from '../../lib/closed-words.ts';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import { itemPageOf } from '../../lib/item-page.ts';
import { WorkProse } from '../../shell.ts';
import { useFerretsWordsHere } from './merge-cards-here.tsx';
import { takenOf } from './unsent-words.tsx';
import './given-answers.css';

interface Taken {
  readonly effect?: string;
  readonly choice?: string;
  readonly text?: string;
  readonly values?: unknown;
}
interface Option {
  readonly id?: unknown;
  readonly label?: unknown;
}

const named = (options: readonly Option[], each: unknown): string => {
  const hit = options.find(option => option.id === each);
  return typeof hit?.label === 'string' ? hit.label : String(each);
};

const wordsOfValue = (value: unknown, options: readonly Option[]): string | undefined => {
  if (typeof value === 'string') return value.trim() === '' ? undefined : named(options, value.trim());
  if (Array.isArray(value)) {
    const joined = value.map(each => named(options, each)).join(', ');
    return joined === '' ? undefined : joined;
  }
  return undefined;
};

/** What a press says when it carried no words, by what the machine recorded. */
const pressed = (effect: string | undefined, kind: string): string | undefined => {
  switch (effect) {
    case 'approve':
      return 'Yes';
    case 'reject':
      return 'No';
    case 'good':
      return 'Good';
    case 'needs-info':
      return 'Needs more information';
    case 'done':
      return kind === 'got-it' ? 'Got it' : kind === 'form' ? 'Sent' : 'Done';
    default:
      return undefined;
  }
};

export interface YourAnswerProps {
  /** The agenda's round, for an item with a round… */
  readonly round?: AgendaRound | undefined;
  /** …or the whole ask, for a plain item (a permission, a merge question, a yes-no). */
  readonly ask?: AskFull | undefined;
  /** "You answered", "Answered by <name>"…: who gave it. */
  readonly lead: string;
  /** Why the whole item closed (an outcome the owner caused elsewhere: Approved, Changes asked, Not now, Refused, or another reason). */
  readonly closeReason?: string | undefined;
  /** What was asked, in the words the open item had. */
  readonly question: string | undefined;
  /** What a program wrote about what it asked (command, folder, repository, number), word for word. */
  readonly facts: string | undefined;
}

export function YourAnswer({ round, ask, lead, closeReason, question, facts }: YourAnswerProps) {
  const whose = useFerretsWordsHere();
  const reply =
    round === undefined
      ? undefined
      : (
          round.agenda.rounds.at(-1) as
            | { readonly reply?: { readonly at?: string; readonly answer?: Taken } }
            | undefined
        )?.reply;
  const answer: Taken | undefined = round === undefined ? (ask?.answer as Taken | undefined) : reply?.answer;
  const at = round === undefined ? ask?.closedAt : reply?.at;
  const action = round?.action;
  const kind = round === undefined ? 'plain' : (itemPageOf(round)?.type ?? action?.type ?? 'got-it');
  const options: readonly Option[] =
    action?.type === 'choice'
      ? action.options
      : ask?.options === undefined
        ? []
        : ask.options.map(option => ({ id: option.label, label: option.label }));
  const lines: { readonly key: string; readonly ask?: string; readonly words: string }[] = [];
  const reason = closeReason ?? ask?.closeReason;
  /** The owner settled it elsewhere (the task page's Approve, Changes, Not now, Refuse): no answer is stored, and the card says the outcome. */
  const outcome = reason !== undefined && (OUTCOME_REASONS as readonly string[]).includes(reason);
  const closedAway = (reason !== undefined && !outcome) || (round?.closedAs === 'dismissed' && !outcome);
  const answered = answer !== undefined && answer.effect !== 'dismiss' && !closedAway;
  if (answered) {
    if (action?.type === 'form') {
      const taken = takenOf(round as AgendaRound);
      for (const field of action.fields) {
        const words = wordsOfValue(
          taken[field.id],
          'options' in field && Array.isArray(field.options) ? field.options : [],
        );
        if (words !== undefined) lines.push({ key: field.id, ask: field.label, words });
      }
    } else if (answer.choice !== undefined) {
      lines.push({ key: 'choice', words: named(options, answer.choice) });
    } else if (
      answer.effect === 'approve' ||
      answer.effect === 'reject' ||
      answer.effect === 'good' ||
      answer.effect === 'needs-info'
    ) {
      // A press that is a verdict says it FIRST, with the words that travelled with it under it: the note never hides the Yes or the No.
      const verdict = pressed(answer.effect, kind);
      if (verdict !== undefined) lines.push({ key: 'pressed', words: verdict });
    }
    if (answer.text !== undefined && answer.text.trim() !== '') lines.push({ key: 'text', words: answer.text.trim() });
    if (lines.length === 0) {
      const words = pressed(answer.effect, action?.type === 'form' ? 'form' : kind);
      if (words !== undefined) lines.push({ key: 'pressed', words });
    }
  }
  const ownerAnswered = lead === 'You answered';
  const name = !answered
    ? outcome
      ? closedWord({ state: 'dismissed', closeReason: reason })
      : // Only an item that was put away or ran out says he gave no answer. One closed for another reason (withdrawn: the program closes it so when he answered in the
        // ferret's own chat; superseded, ...) may have been answered elsewhere, so it says only what is true: "Closed".
        reason === undefined || reason === 'dismissed' || reason === 'expired'
        ? 'Closed without an answer'
        : 'Closed'
    : ownerAnswered
      ? 'Your answer'
      : 'The answer';
  const time = at === undefined || Number.isNaN(new Date(at).getTime()) ? undefined : viewerMoment(at);
  const formed = action?.type === 'form';
  return (
    <section
      aria-label={name}
      className="fy-your-answer"
      data-ask-given=""
      data-ask-part="yours"
      data-program={facts === undefined ? undefined : ''}
    >
      <div className="fy-your-answer__head">
        <h2 className="fy-ask-part__label">{name}</h2>
        <span className="fy-your-answer__when">
          {ownerAnswered || !answered ? null : <span className="fy-your-answer__who">{lead}</span>}
          {time === undefined ? null : <time className="fy-your-answer__time">{time}</time>}
        </span>
      </div>
      {question === undefined ? null : (
        <div className="fy-your-answer__question" data-ask-part="needed">
          <WorkProse docKey={`agenda:${round?.id ?? ask?.id ?? 'ask'}:asked`} text={question} {...whose} />
        </div>
      )}
      {facts === undefined ? null : (
        <div className="fy-your-answer__facts" data-ask-facts="">
          <WorkProse docKey={`agenda:${round?.id ?? ask?.id ?? 'ask'}:asked-facts`} text={facts} {...whose} />
        </div>
      )}
      {lines.map(line => (
        <div
          className="fy-your-answer__line"
          data-ask-given-line=""
          data-form-field={formed && line.ask !== undefined ? '' : undefined}
          data-form-words={formed && line.key === 'text' ? '' : undefined}
          key={line.key}
        >
          {line.ask === undefined ? null : <p className="fy-given__ask">{line.ask}</p>}
          <p
            className="fy-your-answer__text"
            data-long={formed || line.words.length > 120 || /\n\s*\n/u.test(line.words) ? '' : undefined}
            data-note={line.key === 'text' && !formed && lines.length > 1 ? '' : undefined}
          >
            {line.words}
          </p>
        </div>
      ))}
    </section>
  );
}
