/** THE TOPICS OF A MACHINE (`/topics`): a card for each open topic (where it stands, what waits for you), the ones that wait first. A card opens the topic's page. */
import { useLiveRead } from '@ferretry/app';
import { useCallback, useState } from 'react';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { readOverview } from '../lib/topic-cards.ts';
import { useLeadNames } from '../lib/topic-lead-names.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button } from '../shell.ts';
import { ClosedFoot, ClosingStatus, useTopicClosing } from './topic-closing.tsx';
import { TopicCardList } from './topic-cards.tsx';
import { TopicRows } from './topic-rows.tsx';

export interface TopicsPageProps {
  readonly runtime: TopicRuntime;
  readonly onOpen: (topic: string) => void;
  /** A fixed clock for "Changed N min ago". */
  readonly now?: number;
}

export function TopicsPage({ runtime, onOpen, now }: TopicsPageProps) {
  const { state, reload } = useLiveRead(runtime.client, '', readOverview, AsksChangedV2);
  // What this page closed or opened again: the list and the foot read anew.
  const [turn, setTurn] = useState(0);
  const changed = useCallback(() => {
    reload();
    setTurn(each => each + 1);
  }, [reload]);
  const closing = useTopicClosing(runtime, changed);
  const cards = state.kind === 'ready' && state.value.kind === 'cards' ? state.value.cards : undefined;
  const rows = state.kind === 'ready' && state.value.kind === 'rows' ? state.value.list : undefined;
  const leadName = useLeadNames(
    runtime.client,
    cards === undefined ? [] : cards.cards.flatMap(card => (card.lead === null ? [] : [card.lead.id])),
  );
  const none = cards !== undefined ? cards.cards.length === 0 : rows !== undefined && rows.rows.length === 0;
  return (
    <main className="fy-topic" data-topics="">
      <h1 className="fy-topic__title">
        Topics
        {cards === undefined || cards.total === 0 ? null : (
          <span className="fy-topic__muted" data-topics-total="">
            {' '}
            {cards.total}
          </span>
        )}
      </h1>
      {state.kind === 'reading' ? <p role="status">Reading…</p> : null}
      {state.kind === 'failed' || state.kind === 'gone' ? (
        <p role="alert">
          The topics could not be read.{' '}
          <Button onClick={reload} size="sm" type="button" variant="quiet">
            Try again
          </Button>
        </p>
      ) : null}
      {state.kind === 'ready' && none ? (
        <p className="fy-topic__muted" role="status">
          No topic is open. A topic holds what is wanted and what is known of work that goes on for days.
        </p>
      ) : null}
      {cards !== undefined && !none ? (
        <TopicCardList
          cards={cards.cards}
          closing={closing.line}
          leadName={leadName}
          now={now}
          onClose={closing.close}
          onOpen={onOpen}
        />
      ) : null}
      {rows !== undefined && !none ? <TopicRows now={now} onOpen={onOpen} rows={rows.rows} /> : null}
      <ClosingStatus line={closing.line} placed={cards !== undefined && !none} />
      {cards === undefined ? null : (
        <ClosedFoot now={now} onOpen={onOpen} onReopen={closing.reopen} runtime={runtime} version={turn} />
      )}
      {(cards?.more ?? rows?.cut) === true ? (
        <p className="fy-topic__muted">More topics are open than are shown here.</p>
      ) : null}
    </main>
  );
}
