/**
 * CLOSING A TOPIC FROM ITS CARD: the line that says what was done (with "Undo" for ten seconds), and the foot "Closed (N)" with "Open again".
 * Closing is the owner's press and the daemon decides it; a close never decides the questions on the topic (they stay in the Inbox), and the
 * line says so only when there are some. Words are plain and short; a failure says what did not happen and what to do.
 */
import { AsksChangedV2, topicReference } from '@ferretry/core-asks/contract/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { closeTopic, openTopic, type TopicCall, type TopicWriteCall } from '../../contract/index.ts';
import { readClosedCount, readClosedTopics, type TopicList } from '../lib/topic-list.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, useLiveRead } from '../shell.ts';
import { TopicRows } from './topic-rows.tsx';

/** How long "Undo" is offered. */
const UNDO_MS = 10_000;

export interface ClosingLine {
  readonly text: string;
  /** Present while "Undo" is offered. */
  readonly undo?: () => void;
}

const questions = (count: number): string => (count === 1 ? '1 question stays' : `${count} questions stay`);

/** The presses of closing and opening again for one page: what to say now, and the two presses. `changed` re-reads the page's list. */
export function useTopicClosing(
  runtime: TopicRuntime,
  changed: () => void,
): {
  readonly line: ClosingLine | null;
  readonly close: (topic: { readonly id: string; readonly waiting: number }) => void;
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
    (topic: { readonly id: string; readonly waiting: number }): void => {
      const name = topicReference(topic.id);
      closeTopic(client, topic.id).then(
        closed => {
          changed();
          if (!closed) {
            say({ text: `${name} was not open.` });
            return;
          }
          const stays = topic.waiting > 0 ? ` ${questions(topic.waiting)} open in the Inbox.` : '';
          say({ text: `${name} is closed.${stays}`, undo: () => reopen(topic.id) });
          timer.current = setTimeout(() => say({ text: `${name} is closed.${stays}` }), UNDO_MS);
        },
        () => say({ text: `${name} could not be closed. Try again.` }),
      );
    },
    [client, say, changed, reopen],
  );
  return { line, close, reopen };
}

/** One quiet line under the list: what was done, and "Undo" while it is offered. */
export function ClosingStatus({ line }: { readonly line: ClosingLine | null }) {
  if (line === null) return null;
  return (
    <p className="fy-topic__muted" data-topic-closing="" role="status">
      {line.text}{' '}
      {line.undo === undefined ? null : (
        <Button onClick={line.undo} size="sm" type="button" variant="quiet">
          Undo
        </Button>
      )}
    </p>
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
  if (read === null || read.rows.length === 0) return null;
  const { rows, cut } = read;
  return (
    <section className="fy-topic__section" data-closed-topics="">
      <button
        aria-expanded={shown}
        className="fy-topic-closed__head"
        onClick={() => setShown(open => !open)}
        type="button"
      >
        Closed ({cut ? `${rows.length}+` : rows.length})
      </button>
      {shown ? (
        <ul className="fy-topic-closed">
          {rows.map(row => (
            <li className="fy-topic-closed__item" key={row.id}>
              <TopicRows now={now} onOpen={onOpen} rows={[row]} />
              <Button onClick={() => onReopen(row.id)} size="sm" type="button" variant="quiet">
                Open again
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
