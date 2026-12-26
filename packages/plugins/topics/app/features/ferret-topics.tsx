/**
 * THE TOPIC TAB BESIDE A CHAT (`ferret.side`): the topics of ONE ferret. One open topic is drawn at once, by the same component as the
 * topic's own page; more than one is a short list first, with the earlier (archived) ones under it. It asks the owner nothing, so nothing
 * here counts or calls: a topic is read.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import { readEarlierTopicsOf, readTopicsOf } from '../lib/topic-list.ts';
import type { TopicClient, TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, useLiveRead } from '../shell.ts';
import { TopicPage } from './topic-page.tsx';
import { TopicRows } from './topic-rows.tsx';

export interface FerretTopicsProps {
  readonly runtime: TopicRuntime;
  readonly ferret: string;
  /** A fixed clock for "Started N ago". */
  readonly now?: number;
}

const CUT = 'This machine has more topics than were looked through, so one may be missing here.';

export function FerretTopics({ runtime, ferret, now }: FerretTopicsProps) {
  const { state, reload } = useLiveRead(runtime.client, ferret, readTopicsOf, AsksChangedV2);
  // What the reader picked: a topic, or the list. Nothing yet: the one open topic, or the list.
  const [picked, setPicked] = useState<{ readonly topic?: string }>();
  if (state.kind === 'reading')
    return (
      <p className="fy-ferret-topics__line" role="status">
        Reading…
      </p>
    );
  if (state.kind !== 'ready')
    return (
      <p className="fy-ferret-topics__line" role="alert">
        The topics of this ferret could not be read.{' '}
        <Button onClick={reload} size="sm" type="button" variant="quiet">
          Try again
        </Button>
      </p>
    );
  const { rows, cut } = state.value;
  const topic = picked === undefined ? (rows.length === 1 ? rows[0]?.id : undefined) : picked.topic;
  if (topic !== undefined)
    return (
      <div className="fy-ferret-topics" data-ferret-topic={topic}>
        <div className="fy-ferret-topics__bar">
          <Button data-ferret-topics-list="" onClick={() => setPicked({})} size="sm" type="button" variant="quiet">
            All topics of this ferret
          </Button>
        </div>
        <TopicPage key={topic} now={now} runtime={runtime} topic={topic} />
      </div>
    );
  const open = (id: string): void => setPicked({ topic: id });
  return (
    <div className="fy-ferret-topics fy-ferret-topics__line" data-ferret-topics={ferret}>
      <h2 className="fy-topic__label">Topics of this ferret</h2>
      {rows.length === 0 ? (
        <p className="fy-topic__muted" data-ferret-topics-none="" role="status">
          No topic is open. A topic holds what is wanted and what is known of work that goes on for days.
        </p>
      ) : (
        <TopicRows now={now} onOpen={open} rows={rows} />
      )}
      <EarlierTopics client={runtime.client} ferret={ferret} now={now} onOpen={open} />
      {cut ? <p className="fy-topic__muted">{CUT}</p> : null}
    </div>
  );
}

/** The ferret's archived topics, read only where the list is on show; nothing at all while there are none. */
function EarlierTopics({
  client,
  ferret,
  now,
  onOpen,
}: {
  readonly client: TopicClient;
  readonly ferret: string;
  readonly now: number | undefined;
  readonly onOpen: (topic: string) => void;
}) {
  const { state } = useLiveRead(client, ferret, readEarlierTopicsOf, AsksChangedV2);
  if (state.kind === 'failed') return <p className="fy-topic__muted">The earlier topics could not be read.</p>;
  if (state.kind !== 'ready' || state.value.rows.length === 0) return null;
  return (
    <section className="fy-topic__section" data-earlier-topics="">
      <h3 className="fy-topic__label">Earlier</h3>
      <TopicRows now={now} onOpen={onOpen} rows={state.value.rows} />
    </section>
  );
}
