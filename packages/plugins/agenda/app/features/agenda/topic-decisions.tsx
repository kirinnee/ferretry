/**
 * THE DECISIONS TAB (Work E16): the agendas on this topic that wait on the owner, the most urgent and the longest waiting first, each
 * answerable where it stands. A choice shows its options with the writer's recommendation first-marked and its reason; a got-it, a
 * choice and a Later send the reply the agenda's action takes, with the etag just read, so a rewrite while it was open is refused and
 * read again, never answered blind. A form is answered with the CLI's `--values` (no field is drawn here yet).
 */

import { useEffect, useRef, useState } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { askAge } from '../../lib/ask-time.ts';
import { answerChoices, waitingAgendas } from '../../lib/topic-model.ts';
import { type AgendaOpenRead, type AgendaSummaryRead, answerAgenda, readOpenAgenda } from '../../lib/topic-read.ts';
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
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly summary: AgendaSummaryRead;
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
  agendas,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly agendas: readonly AgendaSummaryRead[];
  readonly onAnswered: () => void;
}) {
  const waiting = waitingAgendas(agendas);
  if (waiting.length === 0)
    return (
      <p className="fy-topic__muted" data-empty="decisions" role="status">
        Nothing on this topic waits for you.
      </p>
    );
  return (
    <ol className="fy-topic__list" data-decisions="">
      {waiting.map(summary => (
        <Decision key={summary.id} onAnswered={onAnswered} runtime={runtime} summary={summary} />
      ))}
    </ol>
  );
}
