/**
 * THE TOPIC AN ITEM NAMES, said on the item's own page under its ferret: "Topic: Garden plan #T4.", a press to that topic, and, when that topic is no longer open, what became of it
 * (closed, deleted, or joined into another), by whom, why and until when it can be taken back. A topic that ended is no news to the owner, so the
 * line is quiet; it never says that a topic ended where it did not. The tidy line is read only for an ARCHIVED topic (an empty key asks nobody), and a
 * read that fails is no line. Topics' own page holds the press that takes it back; this page only says.
 */
import { plainWords } from '@ferretry/std';
import {
  AsksChangedV2,
  type TidyLineView,
  TidyLinesSchema,
  topicReference,
  type TopicReadView,
} from '@ferretry/core-asks/contract/v2';
import { type AgendaCall, agendaCall } from '../../../lib/agenda-call.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { TIDY_LINES } from '../../../lib/agenda-wire.ts';
import { readTopic } from '../../../lib/topic-read.ts';
import { topicAddress, useLiveRead } from '../../../shell.ts';

/** The line of what a ferret did to this topic, while it can be taken back; none otherwise. An empty id asks nobody. */
const tidyOf = async (client: AgendaCall, id: string): Promise<TidyLineView | undefined> => {
  if (id === '') return undefined;
  try {
    const { lines } = TidyLinesSchema.parse(await agendaCall(client, TIDY_LINES, { query: { ask: id } }));
    return lines.find(line => line.ask === id && line.what === 'topic' && line.live);
  } catch {
    return undefined;
  }
};

/** The title of a topic; an empty id asks nobody. */
const titleOf = async (client: AgendaCall, id: string): Promise<string | undefined> =>
  id === '' ? undefined : (await readTopic(client, id)).topic.title;

const day = (at: string): string =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });

/** "Zeus closed it: all done. Undo until Jan 29." */
const doneWords = (line: TidyLineView): string => {
  const what = line.kind === 'deleted' ? 'deleted it' : line.kind === 'joined' ? 'joined it' : 'closed it';
  const why = line.why === undefined ? '' : `: ${line.why.replace(/[.\s]+$/u, '')}`;
  return `${line.byName} ${what}${why}. Undo until ${day(line.until)}.`;
};

export function ItemTopicLine({
  runtime,
  id,
  view,
}: {
  readonly runtime: AgendaRuntime;
  readonly id: string;
  /** The topic as it was read (the last good read while a later one fails); none while it has not been read. */
  readonly view: TopicReadView | undefined;
}) {
  const archived = view?.state === 'archived';
  const tidy = useLiveRead(runtime.client, archived ? id : '', tidyOf, AsksChangedV2).state;
  const end = view?.joinedInto;
  const target = useLiveRead(runtime.client, archived && end !== undefined ? end : '', titleOf, AsksChangedV2).state;
  if (view === undefined) return null;
  const line = tidy.kind === 'ready' ? tidy.value : undefined;
  const named = `${plainWords(view.topic.title)} ${topicReference(id)}`;
  const page = topicAddress({ daemon: runtime.connection.daemonId, ferret: view.lead, topic: id });
  const became = !archived
    ? undefined
    : end !== undefined
      ? `It was joined into ${target.kind === 'ready' && target.value !== undefined ? `${plainWords(target.value)} ` : ''}${topicReference(end)}${line === undefined ? '.' : ` — ${doneWords(line)}`}`
      : line === undefined
        ? 'It is closed.'
        : doneWords(line);
  return (
    <p className="fy-item__line fy-item__topic" data-item-topic={archived ? 'ended' : 'open'}>
      Topic: <a href={page}>{named}</a>.
      {became === undefined ? null : ` ${became}`}
    </p>
  );
}
