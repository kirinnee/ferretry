import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ConversationRowProps } from '@ferretry/plugin-conversation/contract';
import { type ReactNode, useEffect, useMemo, useSyncExternalStore } from 'react';
import { PackCallRow, PackRowsProvider } from '../components/pack-call.tsx';
import type { PacksClient } from '../lib/client.ts';
import { packCardsOf } from '../lib/pack-row-cards.ts';
import { createPackTableFeed, type PackTableFeed } from '../lib/pack-table-feed.ts';
import { shellClock } from '../ui.ts';

/** A Pack task is a message-density row, as the transcript's own rows are (`data-transcript-density`). */
const MESSAGE_RHYTHM = { 'data-transcript-density': 'message' } as const;

/** What the chat hands a `conversation.row` panel: the ferret as `subject`, and the row. */
type RowPanelProps = PanelProps & Partial<ConversationRowProps>;

function Cards({
  feed,
  entry,
  ferretId,
}: {
  readonly feed: PackTableFeed;
  readonly entry: NonNullable<RowPanelProps['entry']>;
  readonly ferretId: string;
}) {
  const tasks = useMemo(() => packCardsOf(entry), [entry]);
  useEffect(() => {
    const keys = new Set(tasks.flatMap(task => task.tools?.map(call => call.key) ?? []));
    const clipped = entry.tools?.filter(call => keys.has(call.key) && (call.result?.omitted ?? 0) > 0) ?? [];
    for (const call of clipped) void call.loadResult?.();
    return () => {
      for (const call of clipped) call.cancelResult?.();
    };
  }, [entry, tasks]);
  const rows = useSyncExternalStore(
    onChange => feed.watch(ferretId, onChange),
    () => feed.rows(ferretId),
    () => undefined,
  );
  if (tasks.length === 0) return null;
  return (
    <PackRowsProvider rows={rows}>
      {tasks.map(task =>
        task.pack === undefined ? null : (
          <PackCallRow entry={task} key={task.id} pack={task.pack} rhythm={MESSAGE_RHYTHM} />
        ),
      )}
    </PackRowsProvider>
  );
}

/**
 * The Pack task (`conversation.row` › `pack-call`): beside a transcript row that holds a Pack command the ferret ran
 * (`fy new`, `fy wait`, `fy recommend`), what it started, was refused, collected or was told. It reads the row Conversation
 * offers (the `fy` commands of a tool row, masked as the daemon masked the transcript) and the lead's pack table, so a
 * started helper's state stays live. A row with no Pack command draws nothing and reads nothing.
 */
export const createPanel = (client: PacksClient): ((props: RowPanelProps) => ReactNode) => {
  const feed = createPackTableFeed(client, (ms, run) => shellClock.every(ms, run));
  return function PackCallPanel({ subject, entry }: RowPanelProps) {
    if (subject === undefined || entry === undefined || packCardsOf(entry).length === 0) return null;
    return <Cards entry={entry} feed={feed} ferretId={subject} />;
  };
};
