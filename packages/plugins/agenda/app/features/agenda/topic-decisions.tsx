/**
 * THE DECISIONS TAB (Work E16): the agendas on this topic that wait on the owner, the most urgent and the longest waiting first, each
 * answerable where it stands. The order is the board's: what each answer frees, most first (a machine without a board orders by urgency and age).
 * The controls are those of the agenda's CURRENT round: each decision reads the agenda again whenever the topic moves (an answer, a rewrite, a
 * new round) and draws the action and etag it just read, so a rewrite while the page was open changes the buttons, a new round clears "Sent.",
 * and a press sends the etag of the read that drew the button (a rewrite since is refused and read again, never answered blind). A choice shows
 * its options with the writer's recommendation marked and its reason. A form is answered with the CLI's `--values` (no field is drawn here yet).
 * An OLD ask read as this topic's own agenda is answered where it always was: it gets a link to it, never buttons that would answer 404.
 * An agenda about tasks also offers the slot `agenda.decision-action` (Board's spec gate: the version and an Approve in place): a panel there
 * may claim some of the agenda's own options as its own, and the row then draws the rest. With no panel installed the row is the agenda's alone.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDecisionRanking } from '../../hooks/use-decision-ranking.ts';
import type { MoreOpen } from '../../hooks/use-open-agendas.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import { askAge } from '../../lib/ask-time.ts';
import { AGENDA_DECISION_ACTION_SLOT, type AgendaDecisionSlotProps } from '../../../contract/slots.ts';
import { answerChoices, isOldAsk, rankedWaiting } from '../../lib/topic-model.ts';
import { type AgendaOpenRead, type AgendaSummaryRead, answerAgenda, readOpenAgenda } from '../../lib/topic-read.ts';
import { Button, PanelSlot, RouteLink, useOptionalRouter, useSlotHasUsablePanels, WorkProse } from '../../shell.ts';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending'; readonly key: string }
  /** The reply went in for the round whose etag this is; a round with another etag is a new round. */
  | { readonly kind: 'sent'; readonly etag: string }
  | { readonly kind: 'refused'; readonly message: string };

const IDLE: Phase = { kind: 'idle' };

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

function Decision({
  runtime,
  topic,
  summary,
  stamp,
  frees,
  openIt,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly topic: string;
  readonly summary: AgendaSummaryRead;
  /** Changes whenever the topic read did: the agenda's round is read again on it. */
  readonly stamp: string;
  /** How many tasks the board says answering it frees; absent when it ranks nothing. */
  readonly frees: number | undefined;
  /** Where an OLD ask is answered (and how to get there); absent for an agenda of the new kind. */
  readonly openIt: { readonly to: string; readonly go: (to: string) => void } | undefined;
  readonly onAnswered: () => void;
}) {
  const [read, setRead] = useState<AgendaOpenRead | null>(null);
  const [raw, setPhase] = useState<Phase>(IDLE);
  const [turn, setTurn] = useState(0);
  // The options a panel in the decision slot answers itself (Board's Approve): the row draws no button of its own for them.
  const [claimed, setClaimed] = useState<readonly string[]>([]);
  const claim = useCallback((ids: readonly string[]) => setClaimed(ids), []);
  const hasPanel = useSlotHasUsablePanels(runtime.connection.daemonId, AGENDA_DECISION_ACTION_SLOT);
  const pressing = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` and `turn` re-read the agenda: the topic moved, or a refusal said the round did
  useEffect(() => {
    let live = true;
    readOpenAgenda(runtime.client, summary.id).then(
      found => live && setRead(found),
      () => live && setRead(null),
    );
    return () => {
      live = false;
    };
  }, [runtime.client, summary.id, summary.at, summary.action, stamp, turn]);
  // "Sent." belongs to the round it was sent for: a new open round (another etag) is a fresh question.
  const phase = raw.kind === 'sent' && raw.etag !== read?.etag ? IDLE : raw;
  // The controls are the current round's. Until the read of a rewritten agenda lands, an action the summary no longer shows draws none.
  const choices =
    read === null || openIt !== undefined || read.action.type !== summary.action
      ? []
      : answerChoices(read.action).filter(choice => !claimed.includes(choice.key));
  const press = async (key: string): Promise<void> => {
    const choice = choices.find(each => each.key === key);
    if (read === null || choice === undefined || pressing.current) return;
    pressing.current = true;
    setPhase({ kind: 'sending', key });
    try {
      await answerAgenda(runtime.client, read.id, read.etag, choice.reply);
      setPhase({ kind: 'sent', etag: read.etag });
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
      {openIt === undefined && action?.type === 'choice' ? (
        <p className="fy-topic__why" data-why="">
          Recommended: {action.options.find(option => option.id === action.recommended)?.label}. {action.why}
        </p>
      ) : null}
      {openIt === undefined && action?.type === 'form' ? (
        <p className="fy-topic__muted" data-form-note="">
          This one is a form: answer it with <code>fy topic agenda answer {summary.id} --values file.yaml</code>.
        </p>
      ) : null}
      {openIt === undefined ? null : (
        <p className="fy-topic__muted" data-old-ask="">
          This is an earlier kind of ask: it is answered on its own page.{' '}
          <RouteLink data-open-it="" onNavigate={openIt.go} to={openIt.to}>
            Open it
          </RouteLink>
        </p>
      )}
      {hasPanel && openIt === undefined && read !== null && read.agenda.links.tasks.length > 0 ? (
        <PanelSlot
          daemon={runtime.connection.daemonId}
          props={
            {
              agenda: summary.id,
              topic,
              tasks: read.agenda.links.tasks,
              stamp,
              claim,
              onDone: onAnswered,
            } satisfies AgendaDecisionSlotProps
          }
          slot={AGENDA_DECISION_ACTION_SLOT}
          subject={summary.id}
        />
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
  lead,
  agendas,
  more,
  stamp,
  onAnswered,
}: {
  readonly runtime: AgendaRuntime;
  readonly topic: string;
  /** The topic's lead ferret, whose page an old ask opens on. */
  readonly lead: string | undefined;
  /** Every open agenda of the topic that could be read (see `useOpenAgendas`), and the closed ones its read listed. */
  readonly agendas: readonly AgendaSummaryRead[];
  /** Whether open agendas may still be missing from `agendas`. */
  readonly more: MoreOpen;
  /** Changes whenever the topic read did. */
  readonly stamp: string;
  readonly onAnswered: () => void;
}) {
  // The board ranks what each decision frees; it is read again when the topic moves or the board does (one read for a burst).
  const ranking = useDecisionRanking(runtime, topic, stamp);
  const links = useAgendaLinks();
  const router = useOptionalRouter();
  const daemon = runtime.connection.daemonId;
  const waiting = rankedWaiting(agendas, ranking);
  const note =
    more === 'none' ? null : (
      <p className="fy-topic__muted" data-more-open={more} role="status">
        {more === 'reading'
          ? 'Reading the rest of the open agendas…'
          : 'More agendas are open on this topic than could be read here: answer these and the rest will show.'}
      </p>
    );
  if (waiting.length === 0)
    return (
      <>
        {more === 'reading' ? null : (
          <p className="fy-topic__muted" data-empty="decisions" role="status">
            Nothing on this topic waits for you.
          </p>
        )}
        {note}
      </>
    );
  return (
    <>
      {note}
      <ol className="fy-topic__list" data-decisions="">
        {waiting.map(summary => (
          <Decision
            frees={ranking.frees.get(summary.id)}
            key={summary.id}
            onAnswered={onAnswered}
            openIt={
              isOldAsk(summary, topic)
                ? {
                    to: lead === undefined ? links.agenda(daemon) : links.ask(daemon, lead, summary.id),
                    go: to => router?.navigate(to),
                  }
                : undefined
            }
            runtime={runtime}
            stamp={stamp}
            summary={summary}
            topic={topic}
          />
        ))}
      </ol>
    </>
  );
}
