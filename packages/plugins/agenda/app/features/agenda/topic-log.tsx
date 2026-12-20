/**
 * THE LOG TAB (Work E16): the agendas on this topic that ended, newest first, how each ended and when; "Earlier" reads the next page of
 * closed agendas the topic read says exist (`moreClosed`). The checks of the topic's watches follow (Loops fills them); what the tasks did, the card history, arrives with E20b's one history read.
 */

import { type ReactNode, useState } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { askAge, pacificMoment } from '../../lib/ask-time.ts';
import { endedAgendas } from '../../lib/topic-model.ts';
import { type AgendaSummaryRead, readClosedAgendas } from '../../lib/topic-read.ts';
import { Button } from '../../shell.ts';

export function TopicLog({
  runtime,
  topic,
  agendas,
  moreClosed,
  checks,
}: {
  readonly runtime: AgendaRuntime;
  /** The watch checks other plugins add (Loops, in a slot), newest first; shown under the ended agendas. */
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
  const shown = endedAgendas([...agendas, ...older.filter(each => !agendas.some(known => known.id === each.id))]);
  const more = async (): Promise<void> => {
    if (next === undefined || reading) return;
    setReading(true);
    setFailed(false);
    try {
      const page = await readClosedAgendas(runtime.client, topic, next);
      setPaged(current => ({ older: [...(current?.older ?? []), ...page.agendas], next: page.next }));
    } catch {
      setFailed(true);
    } finally {
      setReading(false);
    }
  };
  if (shown.length === 0)
    return (
      <div className="fy-topic__log" data-log="">
        <p className="fy-topic__muted" data-empty="log" role="status">
          Nothing on this topic has ended yet.
        </p>
        {checks}
      </div>
    );
  return (
    <div className="fy-topic__log" data-log="">
      <ol className="fy-topic__list">
        {shown.map(agenda => (
          <li className="fy-topic__log-row kt-panel" data-agenda={agenda.id} key={agenda.id}>
            <span className="fy-topic__decision-title">{agenda.title}</span>
            <span className="fy-topic__muted">
              {agenda.state} · {askAge(agenda.at)} · {pacificMoment(agenda.at)}
            </span>
          </li>
        ))}
      </ol>
      {next === undefined ? null : (
        <Button busy={reading} onClick={() => void more()} type="button">
          Earlier
        </Button>
      )}
      {failed ? (
        <p className="fy-topic__error" role="alert">
          The earlier agendas could not be read.
        </p>
      ) : null}
      {checks}
    </div>
  );
}
