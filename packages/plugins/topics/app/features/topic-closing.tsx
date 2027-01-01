/**
 * CLOSING A TOPIC FROM ITS CARD: the line that says what was done (with "Undo" for ten seconds), and the foot "Closed (N)" with "Open again".
 * Closing is the owner's press and the daemon decides it; a close never decides the questions on the topic (they stay in the Inbox), and the
 * line says so only when there are some. Words are plain and short; a failure says what did not happen and what to do.
 */
import { plainWords } from '@ferretry/std';
import { AsksChangedV2, type TidyLineView, topicReference } from '@ferretry/core-asks/contract/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { closeTopic, openTopic, type TopicCall, type TopicWriteCall } from '../../contract/index.ts';
import { readClosedCount, readClosedTopics, readTidyLines, type TopicList } from '../lib/topic-list.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, useLiveRead } from '../shell.ts';
import { TopicRows } from './topic-rows.tsx';

/** How long "Undo" is offered. */
const UNDO_MS = 10_000;

export interface ClosingLine {
  readonly text: string;
  /** Present while "Undo" is offered. */
  readonly undo?: () => void;
  /** Where the closed card stood in its list: the line stands in that place, where the eye already is. Absent: under the list. */
  readonly index?: number;
  /** Starts the ten seconds of "Undo": called when the line is SEEN (or at once where nothing can tell). */
  readonly start?: () => void;
}

const questions = (count: number): string => (count === 1 ? '1 question stays' : `${count} questions stay`);

/** The presses of closing and opening again for one page: what to say now, and the two presses. `changed` re-reads the page's list. */
export function useTopicClosing(
  runtime: TopicRuntime,
  changed: () => void,
): {
  readonly line: ClosingLine | null;
  readonly close: (topic: { readonly id: string; readonly waiting: number }, index?: number) => void;
  readonly reopen: (id: string) => void;
} {
  const [line, setLine] = useState<ClosingLine | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
      clearTimeout(timer.current);
    },
    [],
  );
  const say = useCallback((next: ClosingLine | null): void => {
    clearTimeout(timer.current);
    if (live.current) setLine(next);
  }, []);
  const client = runtime.client as unknown as TopicWriteCall;

  const reopen = useCallback(
    (id: string): void => {
      openTopic(client, id).then(
        opened => {
          say({
            text: opened ? `${topicReference(id)} is open again.` : `${topicReference(id)} is already open.`,
          });
          changed();
        },
        () => say({ text: `${topicReference(id)} could not be opened again. Try again.` }),
      );
    },
    [client, say, changed],
  );

  const close = useCallback(
    (topic: { readonly id: string; readonly waiting: number }, index?: number): void => {
      const name = topicReference(topic.id);
      closeTopic(client, topic.id).then(
        closed => {
          changed();
          if (!closed) {
            say({ text: `${name} was not open.` });
            return;
          }
          const stays = topic.waiting > 0 ? ` ${questions(topic.waiting)} open in the Inbox.` : '';
          const spoken = `${name} is closed.${stays}`;
          let started = false;
          // The ten seconds start when the line is seen, not when the press was answered: a line out of sight cannot be undone.
          const start = (): void => {
            if (started) return;
            started = true;
            timer.current = setTimeout(() => say({ text: spoken }), UNDO_MS);
          };
          say({ text: spoken, undo: () => reopen(topic.id), start, ...(index === undefined ? {} : { index }) });
        },
        () => say({ text: `${name} could not be closed. Try again.` }),
      );
    },
    [client, say, changed, reopen],
  );
  return { line, close, reopen };
}

/** The line and its Undo. */
function Words({ line }: { readonly line: ClosingLine }) {
  return (
    <>
      {line.text}{' '}
      {line.undo === undefined ? null : (
        <Button onClick={line.undo} size="sm" type="button" variant="quiet">
          Undo
        </Button>
      )}
    </>
  );
}

/** The line in the place of the closed card (a row of the card list): it starts the ten seconds of Undo when it first shows on the screen. */
export function PlacedLine({ line }: { readonly line: ClosingLine }) {
  const box = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const { start } = line;
    if (start === undefined) return;
    const at = box.current;
    if (at === null || typeof IntersectionObserver === 'undefined') {
      start();
      return;
    }
    const watch = new IntersectionObserver(seen => {
      if (!seen.some(each => each.isIntersecting)) return;
      watch.disconnect();
      start();
    });
    watch.observe(at);
    return () => watch.disconnect();
  }, [line]);
  return (
    <li className="fy-topic-card__item fy-topic-card__closed" data-topic-closing="" ref={box}>
      <Words line={line} />
    </li>
  );
}

/**
 * What was done, said for a screen reader by a live region that is always there and always holds the line (so the line that comes in a
 * card's place, a refusal and "is open again" are all read), and, where no card list shows the line, as one quiet line under the list.
 */
export function ClosingStatus({ line, placed }: { readonly line: ClosingLine | null; readonly placed: boolean }) {
  const inPlace = placed && line?.index !== undefined;
  useEffect(() => {
    if (!inPlace) line?.start?.();
  }, [line, inPlace]);
  return (
    <>
      <p aria-live="polite" className="sr-only" data-topic-spoken="" role="status">
        {line?.text ?? ''}
      </p>
      {line === null || inPlace ? null : (
        <p className="fy-topic__muted" data-topic-closing="">
          <Words line={line} />
        </p>
      )}
    </>
  );
}

/** The day the Undo of a line ends, in Pacific time ("Jan 28"). */
export const untilOf = (line: TidyLineView): string =>
  new Date(line.until).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });

/** One quiet line of what a ferret did by itself: "Zeus closed it: all done. Undo until Jan 28." */
export function TidyWords({ line }: { readonly line: TidyLineView | undefined }) {
  if (line === undefined) return null;
  return (
    <span className="fy-topic__muted fy-topic-closed__why" data-topic-tidy="">
      {line.byName}{' '}
      {line.kind === 'deleted'
        ? 'deleted it'
        : line.kind === 'joined'
          ? `joined it into ${line.into === undefined ? 'another topic' : topicReference(line.into)}`
          : 'closed it'}
      {line.why === undefined ? '' : `: ${line.why.replace(/[.\s]+$/u, '')}`}. Undo until {untilOf(line)}.
    </span>
  );
}

/** What the foot reads: the whole list when it is opened (the id ends in ':all'), else one small page for the number. */
const readFoot = (client: TopicCall, id: string): Promise<TopicList> =>
  id.endsWith(':all') ? readClosedTopics(client) : readClosedCount(client);

/** The foot: "Closed (4)", shut. Opened: each closed topic (it opens as before) with "Open again". Nothing at all while none is closed. */
export function ClosedFoot({
  runtime,
  onOpen,
  onReopen,
  now,
  version,
}: {
  readonly runtime: TopicRuntime;
  readonly onOpen: (topic: string) => void;
  readonly onReopen: (topic: string) => void;
  readonly now?: number | undefined;
  /** Changes when this page closed or opened a topic, so the foot reads again. */
  readonly version: number;
}) {
  const [shown, setShown] = useState(false);
  // Shut: one small read for the number. The whole list (up to ten reads) is read only while it is opened.
  const { state } = useLiveRead(
    runtime.client,
    `${String(version)}:${shown ? 'all' : 'count'}`,
    readFoot,
    AsksChangedV2,
  );
  const last = useRef<TopicList | null>(null);
  if (state.kind === 'ready') last.current = state.value;
  const read = state.kind === 'ready' ? state.value : last.current;
  // What ferrets closed or deleted by themselves in the last 30 days: who, why, and the Undo that is still there.
  const tidy = useLiveRead(runtime.client, `${String(version)}:tidy`, readTidyLines, AsksChangedV2).state;
  const lines = tidy.kind === 'ready' ? tidy.value : [];
  const deleted = lines.filter(line => line.kind === 'deleted');
  const closedBy = new Map(lines.filter(line => line.kind !== 'deleted').map(line => [line.ask, line]));
  if ((read === null || read.rows.length === 0) && deleted.length === 0) return null;
  const rows = read?.rows ?? [];
  const cut = read?.cut ?? false;
  return (
    <section className="fy-topic__section" data-closed-topics="">
      <button
        aria-expanded={shown}
        className="fy-topic-closed__head"
        onClick={() => setShown(open => !open)}
        type="button"
      >
        Closed ({cut ? `${rows.length + deleted.length}+` : rows.length + deleted.length})
      </button>
      {shown ? (
        <ul className="fy-topic-closed">
          {rows.map(row => (
            <li className="fy-topic-closed__item" key={row.id}>
              <TopicRows now={now} onOpen={onOpen} rows={[row]} stands="Archived" />
              <TidyWords line={closedBy.get(row.id)} />
              <Button onClick={() => onReopen(row.id)} size="sm" type="button" variant="quiet">
                {closedBy.get(row.id)?.kind === 'joined' ? 'Undo' : 'Open again'}
              </Button>
            </li>
          ))}
          {deleted.map(line => (
            <li className="fy-topic-closed__item" data-topic-deleted="" key={line.ask}>
              <span>
                {topicReference(line.ask)} {plainWords(line.title)}
              </span>
              <TidyWords line={line} />
              <Button onClick={() => onReopen(line.ask)} size="sm" type="button" variant="quiet">
                Bring back
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
