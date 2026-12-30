/**
 * THE TOPIC TAB BESIDE A CHAT (`ferret.side`): the topics of ONE ferret. One open topic is drawn at once, by the same component as the
 * topic's own page; more than one is a list first, with the earlier (archived) ones under it. The arrow before its title always leads to that
 * list, so it can be found with one topic too. A topic named in the chat and pressed there is shown here, whoever leads it. It asks the owner nothing, so
 * nothing here counts or calls: a topic is read.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { useEffect } from 'react';
import { pageAddress } from '../lib/topic-pages.ts';
import { readOverview } from '../lib/topic-cards.ts';
import { readEarlierTopicsOf, type TopicRow } from '../lib/topic-list.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, useLiveRead, useVisitState } from '../shell.ts';
import { ClosingStatus, useTopicClosing } from './topic-closing.tsx';
import { TopicCardList } from './topic-cards.tsx';
import { TopicPage } from './topic-page.tsx';
import { TopicRows } from './topic-rows.tsx';

export interface FerretTopicsProps {
  readonly runtime: TopicRuntime;
  readonly ferret: string;
  /** The topic a press in the chat asked for; each press is a new object. */
  readonly asked?: { readonly topic: string; readonly page?: string | undefined } | undefined;
  /** A fixed clock for "started N ago". */
  readonly now?: number;
}

interface Picked {
  readonly topic?: string;
  readonly tab?: string;
}
const pickedOf = (asked: FerretTopicsProps['asked']): Picked | undefined =>
  asked === undefined
    ? undefined
    : { topic: asked.topic, ...(asked.page === undefined ? {} : { tab: pageAddress(asked.page) }) };

const CUT = 'This machine has more topics than were looked through, so one may be missing here.';

export function FerretTopics({ runtime, ferret, asked, now }: FerretTopicsProps) {
  const { state, reload } = useLiveRead(runtime.client, ferret, readOverview, AsksChangedV2);
  const closing = useTopicClosing(runtime, reload);
  const earlier = useLiveRead(runtime.client, ferret, readEarlierTopicsOf, AsksChangedV2).state;
  // What the reader picked: a topic (and its tab, as `?tab=` writes it), or the list. Nothing yet: the one open topic, or the list. Back brings it again.
  const [picked, setPicked] = useVisitState<Picked | undefined>(`topics:${ferret}`, () => pickedOf(asked));
  useEffect(() => {
    if (asked !== undefined) setPicked(pickedOf(asked));
  }, [asked, setPicked]);
  // The one topic drawn by itself is what the reader has open from then on: a second one the ferret starts does not put the list in its place.
  const ids =
    state.kind === 'ready'
      ? (state.value.kind === 'cards' ? state.value.cards.cards : state.value.list.rows).map(each => each.id)
      : [];
  const only = ids.length === 1 ? ids[0] : undefined;
  useEffect(() => {
    if (only !== undefined) setPicked(held => held ?? { topic: only });
  }, [only, setPicked]);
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
  const shown = state.value;
  const cut = shown.kind === 'cards' ? shown.cards.more : shown.list.cut;
  const topic = picked === undefined ? only : picked.topic;
  const past = earlier.kind === 'ready' ? earlier.value.rows : [];
  if (topic !== undefined)
    return (
      <div className="fy-ferret-topics" data-ferret-topic={topic}>
        <TopicPage
          key={topic}
          now={now}
          onList={() => setPicked({})}
          onOpenTopic={to => setPicked({ topic: to })}
          onTab={tab => setPicked({ topic, tab })}
          runtime={runtime}
          tab={picked?.tab ?? null}
          topic={topic}
        />
      </div>
    );
  const open = (id: string): void => setPicked({ topic: id });
  return (
    <div className="fy-ferret-topics fy-ferret-topics__list" data-ferret-topics={ferret}>
      {ids.length === 0 ? (
        <p className="fy-topic__muted" data-ferret-topics-none="" role="status">
          No topic is open. A topic holds what is wanted and what is known of work that goes on for days.
        </p>
      ) : shown.kind === 'cards' ? (
        <TopicCardList
          cards={shown.cards.cards}
          closing={closing.line}
          now={now}
          onClose={closing.close}
          onOpen={open}
        />
      ) : (
        <TopicRows now={now} onOpen={open} rows={shown.list.rows} />
      )}
      <ClosingStatus line={closing.line} placed={ids.length > 0 && shown.kind === 'cards'} />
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
      <TopicRows now={now} onOpen={onOpen} rows={rows} stands="Archived" />
    </section>
  );
}
