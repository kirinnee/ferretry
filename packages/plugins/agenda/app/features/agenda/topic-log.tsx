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

import { type ReactNode, useState } from 'react';
import { useTaskHistory } from '../../hooks/use-places.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { useAgendaLinks } from '../../lib/agenda-links.ts';
import { askAge, pacificMoment } from '../../lib/ask-time.ts';
import { type LogEntry, mergeLog } from '../../lib/places-log.ts';
import { endedAgendas, endedAt, endedWords } from '../../lib/topic-model.ts';
import { type AgendaSummaryRead, readClosedAgendas } from '../../lib/topic-read.ts';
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
  readonly moreClosed: string | undefined;
}) {
  // Pagination starts with the first press of Earlier. Until then the continuation is the topic read's own (`moreClosed`, live: an agenda that
  // closes while the Log is open makes Earlier appear); after it, the page's own. All of it belongs to this topic: the page is keyed by it.
  const [paged, setPaged] = useState<{
    readonly older: readonly AgendaSummaryRead[];
    readonly next: string | undefined;
  } | null>(null);
  const older = paged?.older ?? [];
  const next = paged === null ? moreClosed : paged.next;
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const history = useTaskHistory(runtime.client, topic);
  const links = useAgendaLinks();
  const daemon = runtime.connection.daemonId;
  const ended = [...agendas, ...older.filter(each => !agendas.some(known => known.id === each.id))];
  const lines = topicLogLines(ended, next !== undefined, history.entries, history.more);
  const more = next !== undefined || history.more;
  const earlier = async (): Promise<void> => {
    if (reading) return;
    if (history.more) history.loadMore();
    if (next === undefined) return;
    setReading(true);
    setFailed(false);
    const loaded = agendas.filter(agenda => agenda.state !== 'open');
    try {
      const page = await readClosedAgendas(runtime.client, topic, next);
      // The first press keeps the closed agendas the live read held WHEN it went (the cursor is that read's): the live first page shifts when
      // another agenda closes, and a row that fell off its end would otherwise be in neither list, a hole between it and the page just read.
      setPaged(current => ({ older: [...(current?.older ?? loaded), ...page.agendas], next: page.next }));
    } catch {
      setFailed(true);
    } finally {
      setReading(false);
    }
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
                  line.title
                ) : (
                  <RouteLink to={card}>{line.title}</RouteLink>
                )}
              </span>
              <span className="fy-topic__muted">
                {line.detail === undefined ? null : `${line.detail} · `}
                {askAge(line.at)} · {pacificMoment(line.at)}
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
