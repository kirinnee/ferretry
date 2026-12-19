/**
 * THE DECISIONS TAB (Work E16): the agendas on this topic that wait on the owner, the most urgent and the longest waiting first, each
 * answerable where it stands. The order is the board's: what each answer frees, most first (a machine without a board orders by urgency and age). A choice shows its options with the writer's recommendation first-marked and its reason; a got-it, a
 * choice and a Later send the reply the agenda's action takes, with the etag just read, so a rewrite while it was open is refused and
 * read again, never answered blind. A form is answered with the CLI's `--values` (no field is drawn here yet).
 */

import { useEffect, useRef, useState } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { askAge } from '../../lib/ask-time.ts';
import { answerChoices, mayHaveMoreOpen, rankedWaiting } from '../../lib/topic-model.ts';
import {
  type AgendaOpenRead,
  type AgendaSummaryRead,
  answerAgenda,
  type DecisionRanking,
  NO_RANKING,
  readDecisionRanking,
  readOpenAgenda,
} from '../../lib/topic-read.ts';
import { Button, WorkProse } from '../../shell.ts';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending'; readonly key: string }
  | { readonly kind: 'sent' }
  | { readonly kind: 'refused'; readonly message: string };

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

function Decision({
  runtime,
  summary,
  frees,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly summary: AgendaSummaryRead;
  /** How many tasks the board says answering it frees; absent when it ranks nothing. */
  readonly frees: number | undefined;
  readonly onAnswered: () => void;
}) {
  const [read, setRead] = useState<AgendaOpenRead | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [turn, setTurn] = useState(0);
  const pressing = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `turn` re-reads the agenda after a refusal
  useEffect(() => {
    let live = true;
    readOpenAgenda(runtime.client, summary.id).then(
      found => live && setRead(found),
      () => live && setRead(null),
    );
    return () => {
      live = false;
    };
  }, [runtime.client, summary.id, summary.at, turn]);
  const choices = read === null ? [] : answerChoices(read.action);
  const press = async (key: string): Promise<void> => {
    const choice = choices.find(each => each.key === key);
    if (read === null || choice === undefined || pressing.current) return;
    pressing.current = true;
    setPhase({ kind: 'sending', key });
    try {
      await answerAgenda(runtime.client, read.id, read.etag, choice.reply);
      setPhase({ kind: 'sent' });
      onAnswered();
    } catch (failure) {
      setPhase({ kind: 'refused', message: wordsOf(failure) });
      setTurn(value => value + 1);
    } finally {
      pressing.current = false;
    }
  };
  const action = read?.action;
  return (
    <li className="fy-topic__decision kt-panel" data-agenda={summary.id} data-urgency={summary.urgency}>
      <div className="fy-topic__decision-head">
        <h3 className="fy-topic__decision-title">{summary.title}</h3>
        <span className="fy-topic__muted">{askAge(summary.at)}</span>
      </div>
      {frees === undefined || frees === 0 ? null : (
        <p className="fy-topic__muted" data-frees="">
          Answering this frees {frees} {frees === 1 ? 'task' : 'tasks'}.
        </p>
      )}
      {read === null ? null : <WorkProse docKey={`agenda:${summary.id}:where`} text={read.agenda.whereWeAre} />}
      {action?.type === 'choice' ? (
        <p className="fy-topic__why" data-why="">
          Recommended: {action.options.find(option => option.id === action.recommended)?.label}. {action.why}
        </p>
      ) : null}
      {action?.type === 'form' ? (
        <p className="fy-topic__muted" data-form-note="">
          This one is a form: answer it with <code>fy topic agenda answer {summary.id} --values file.yaml</code>.
        </p>
      ) : null}
      <div className="fy-topic__answers">
        {choices.map(choice => (
          <Button
            busy={phase.kind === 'sending' && phase.key === choice.key}
            data-recommended={choice.recommended ? '' : undefined}
            disabled={phase.kind === 'sending' || phase.kind === 'sent'}
            key={choice.key}
            onClick={() => void press(choice.key)}
            type="button"
            variant={choice.recommended ? 'primary' : 'outline'}
          >
            {choice.label}
          </Button>
        ))}
      </div>
      {phase.kind === 'sent' ? (
        <p className="fy-topic__muted" role="status">
          Sent.
        </p>
      ) : null}
      {phase.kind === 'refused' ? (
        <p className="fy-topic__error" role="alert">
          {phase.message}
        </p>
      ) : null}
    </li>
  );
}

export function TopicDecisions({
  runtime,
  topic,
  agendas,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly topic: string;
  readonly agendas: readonly AgendaSummaryRead[];
  readonly onAnswered: () => void;
}) {
  const [ranking, setRanking] = useState<DecisionRanking>(NO_RANKING);
  // The board ranks what each decision frees; it is read again when the agendas change (an answer, a new ask).
  const signature = agendas.map(agenda => `${agenda.id}:${agenda.state}:${agenda.at}`).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` is the re-read signal
  useEffect(() => {
    let live = true;
    void readDecisionRanking(runtime.client, topic).then(found => live && setRanking(found));
    return () => {
      live = false;
    };
  }, [runtime.client, topic, signature]);
  const waiting = rankedWaiting(agendas, ranking);
  const more = mayHaveMoreOpen(agendas) ? (
    <p className="fy-topic__muted" data-more-open="" role="status">
      More agendas are open on this topic than are listed here: answer these and the rest will show.
    </p>
  ) : null;
  if (waiting.length === 0)
    return (
      <>
        <p className="fy-topic__muted" data-empty="decisions" role="status">
          Nothing on this topic waits for you.
        </p>
        {more}
      </>
    );
  return (
    <>
      {more}
      <ol className="fy-topic__list" data-decisions="">
        {waiting.map(summary => (
          <Decision
            frees={ranking.frees.get(summary.id)}
            key={summary.id}
            onAnswered={onAnswered}
            runtime={runtime}
            summary={summary}
          />
        ))}
      </ol>
    </>
  );
}
