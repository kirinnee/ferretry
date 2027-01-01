/**
 * THE LOG TAB (Work E16): what happened on this topic, newest first, in one list. Three things go into it:
 *
 *   the agendas that ended   how each ended and when; "Earlier" reads the next page of closed agendas the topic read says exist (`moreClosed`)
 *   what the tasks did       the card history (stage moves, approvals, PR links, checks), Board's ONE history read narrowed to this topic
 *                            (`GET /v1/board/history?topic=`, `useTaskHistory`); a machine without a board has none and says nothing
 *   the watch checks         Loops' panel in `agenda.topic-checks`, drawn under the list
 *
 * The two lists are merged by `mergeLog` (the Places Log's own rule): a page of one source never shows a row that a page of the other,
 * not yet read, could still outrank. "Earlier" reads the next page of every source that has one.
 */

import { plainWords } from '@ferretry/std';
import { viewerMoment } from '@ferretry/app';
import type { AgendaSummaryRead, ClosedCursor } from '@ferretry/core-asks/contract/v2';
import type { ReactNode } from 'react';
import { useClosedAgendas } from '../../hooks/use-closed-agendas.ts';
import { useTaskHistory } from '../../hooks/use-places.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import { askAge } from '../../lib/ask-time.ts';
import { type LogEntry, mergeLog } from '../../lib/places-log.ts';
import { endedAgendas, endedAt, endedWords } from '../../lib/topic-model.ts';
import { Button, RouteLink } from '../../shell.ts';

const AGENDA_KEY = 'agenda:';

/** An ended agenda as one line of the Log: its title, how it ended. */
export const agendaLogEntry = (agenda: AgendaSummaryRead): LogEntry => ({
  key: `${AGENDA_KEY}${agenda.id}`,
  kind: 'closed',
  at: endedAt(agenda),
  title: agenda.title,
  detail: endedWords(agenda),
});

/** The Log's lines: the ended agendas and the task history, merged newest first (a source with more behind it holds back what it could outrank). */
export const topicLogLines = (
  agendas: readonly AgendaSummaryRead[],
  agendasMore: boolean,
  history: readonly LogEntry[],
  historyMore: boolean,
): readonly LogEntry[] =>
  mergeLog([
    { entries: endedAgendas(agendas).map(agendaLogEntry), more: agendasMore },
    { entries: history, more: historyMore },
  ]);

export function TopicLog({
  runtime,
  topic,
  agendas,
  moreClosed,
  checks,
}: {
  readonly runtime: AgendaRuntime;
  /** The watch checks other plugins add (Loops, in a slot), newest first; shown under the log. */
  readonly checks?: ReactNode;
  readonly topic: string;
  readonly agendas: readonly AgendaSummaryRead[];
  readonly moreClosed: ClosedCursor | undefined;
}) {
  // The closed agendas are paged in the order the Log shows them; the first page is live, and whatever it does after Earlier was pressed
  // (an agenda closes, one closes late, one is brought back) the whole loaded interval is reconciled (see `useClosedAgendas`).
  const closed = useClosedAgendas(runtime, topic, agendas, moreClosed);
  const { next, reading, failed } = closed;
  const history = useTaskHistory(runtime.client, topic);
  const links = useAgendaLinks();
  const daemon = runtime.connection.daemonId;
  const lines = topicLogLines(closed.agendas, next !== undefined, history.entries, history.more);
  const more = next !== undefined || history.more;
  const earlier = async (): Promise<void> => {
    if (reading) return;
    if (history.more) history.loadMore();
    await closed.earlier();
  };
  if (lines.length === 0 && !more && !history.reading)
    return (
      <div className="fy-topic__log" data-log="">
        <p className="fy-topic__muted" data-empty="log" role="status">
          Nothing has happened on this topic yet.
        </p>
        {checks}
      </div>
    );
  return (
    <div className="fy-topic__log" data-log="">
      <ol className="fy-topic__list">
        {lines.map(line => {
          const agenda = line.key.startsWith(AGENDA_KEY) ? line.key.slice(AGENDA_KEY.length) : undefined;
          const card = line.card === undefined ? undefined : links.card(daemon, line.card);
          return (
            <li
              className="fy-topic__log-row kt-panel"
              data-agenda={agenda}
              data-log-kind={line.kind}
              data-task={line.card}
              key={line.key}
            >
              <span className="fy-topic__decision-title">
                {card === undefined || line.card === undefined ? (
                  plainWords(line.title)
                ) : (
                  <RouteLink to={card}>{plainWords(line.title)}</RouteLink>
                )}
              </span>
              <span className="fy-topic__muted">
                {line.detail === undefined ? null : `${line.detail} · `}
                {askAge(line.at)} · {viewerMoment(line.at)}
              </span>
            </li>
          );
        })}
      </ol>
      {more ? (
        <Button busy={reading || history.reading} onClick={() => void earlier()} type="button">
          Earlier
        </Button>
      ) : null}
      {failed ? (
        <p className="fy-topic__error" role="alert">
          The earlier agendas could not be read.
        </p>
      ) : null}
      {history.failed ? (
        <p className="fy-topic__error" data-history-failed="" role="alert">
          The earlier task history could not be read.
        </p>
      ) : null}
      {checks}
    </div>
  );
}
