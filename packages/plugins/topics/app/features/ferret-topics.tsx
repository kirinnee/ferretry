/**
 * THE TOPIC TAB BESIDE A CHAT (`ferret.side`): the topics of ONE ferret. One open topic is drawn at once, by the same component as the
 * topic's own page; more than one is a list first, with the earlier (archived) ones under it. "← Topics" always leads to that list, so it can
 * be found with one topic too. A topic named in the chat and pressed there is shown here, whoever leads it. It asks the owner nothing, so
 * nothing here counts or calls: a topic is read.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useEffect, useState } from 'react';
import { readEarlierTopicsOf, readTopicsOf, type TopicRow } from '../lib/topic-list.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, useLiveRead } from '../shell.ts';
import { TopicPage } from './topic-page.tsx';
import { TopicRows } from './topic-rows.tsx';

export interface FerretTopicsProps {
  readonly runtime: TopicRuntime;
  readonly ferret: string;
  /** The topic a press in the chat asked for; each press is a new object. */
  readonly asked?: { readonly topic: string } | undefined;
  /** A fixed clock for "started N ago". */
  readonly now?: number;
}

const CUT = 'This machine has more topics than were looked through, so one may be missing here.';

export function FerretTopics({ runtime, ferret, asked, now }: FerretTopicsProps) {
  const { state, reload } = useLiveRead(runtime.client, ferret, readTopicsOf, AsksChangedV2);
  const earlier = useLiveRead(runtime.client, ferret, readEarlierTopicsOf, AsksChangedV2).state;
  // What the reader picked: a topic, or the list. Nothing yet: the one open topic, or the list.
  const [picked, setPicked] = useState<{ readonly topic?: string } | undefined>(asked);
  useEffect(() => {
    if (asked !== undefined) setPicked(asked);
  }, [asked]);
  // The one topic drawn by itself is what the reader has open from then on: a second one the ferret starts does not put the list in its place.
  const only = state.kind === 'ready' && state.value.rows.length === 1 ? state.value.rows[0]?.id : undefined;
  useEffect(() => {
    if (only !== undefined) setPicked(held => held ?? { topic: only });
  }, [only]);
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
  const topic = picked === undefined ? only : picked.topic;
  const past = earlier.kind === 'ready' ? earlier.value.rows : [];
  if (topic !== undefined)
    return (
      <div className="fy-ferret-topics" data-ferret-topic={topic}>
        <Button
          aria-label="All topics of this ferret"
          className="fy-ferret-topics__back"
          data-ferret-topics-list=""
          onClick={() => setPicked({})}
          type="button"
          variant="quiet"
        >
          <span aria-hidden="true">←</span> Topics
        </Button>
        <TopicPage key={topic} now={now} runtime={runtime} topic={topic} />
      </div>
    );
  const open = (id: string): void => setPicked({ topic: id });
  return (
    <div className="fy-ferret-topics fy-ferret-topics__list" data-ferret-topics={ferret}>
      {rows.length === 0 ? (
        <p className="fy-topic__muted" data-ferret-topics-none="" role="status">
          No topic is open. A topic holds what is wanted and what is known of work that goes on for days.
        </p>
      ) : (
        <TopicRows now={now} onOpen={open} rows={rows} />
      )}
      {earlier.kind === 'failed' ? <p className="fy-topic__muted">The earlier topics could not be read.</p> : null}
      <EarlierTopics now={now} onOpen={open} rows={past} />
      {cut ? <p className="fy-topic__muted">{CUT}</p> : null}
    </div>
  );
}

/** The ferret's archived topics; nothing at all while there are none. */
function EarlierTopics({
  rows,
  now,
  onOpen,
}: {
  readonly rows: readonly TopicRow[];
  readonly now: number | undefined;
  readonly onOpen: (topic: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="fy-topic__section" data-earlier-topics="">
      <h3 className="fy-topic__label">Earlier</h3>
      <TopicRows now={now} onOpen={onOpen} rows={rows} />
    </section>
  );
}
