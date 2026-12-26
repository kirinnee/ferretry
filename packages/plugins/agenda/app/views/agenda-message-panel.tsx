/**
 * The `conversation.row-body` panel `agenda-message`: the owner's reply on an agenda item (a pick, typed words, a reply naming
 * `^A6`) drawn as its compact card INSTEAD of the raw words. Conversation hands the row, the plain words as `fallback` and, for a send
 * still on its way, `onItsWay`; a message that is no reply on an item returns `fallback` as it is, and reads nothing.
 *
 * The card is only the body of the message. A text the reader does not recognise in full is the chat's own words, so the owner's words
 * are never lost to a card; an item that is gone or not held shows the title the text itself carried, or none. The titles of the plain
 * form (`^A6 words`) come from the list this ferret's chat already HOLDS (never a read of its own: a chat of many replies must not start
 * a read loop beside the one that is there).
 */

import { readBoardPress, readOwnerReply } from '@ferretry/core-asks/contract/v2';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ConversationRowBodyProps } from '@ferretry/plugin-conversation/contract';
import { type ReactNode, useMemo, useSyncExternalStore } from 'react';
import { OwnerReplyCards } from '../components/agenda-message.tsx';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ferretQuery } from '../lib/ask-find.ts';

/** What the chat hands a `conversation.row-body` panel: the ferret as `subject`, the row, and the plain words. */
type RowBodyPanelProps = PanelProps &
  Partial<Omit<ConversationRowBodyProps, 'fallback'>> & { readonly fallback?: ReactNode };

/** The titles of this ferret's HELD open list, by `A6`: nothing is read, started or kept alive here. */
function useHeldTitles(runtime: AgendaRuntime, ferret: string): ReadonlyMap<string, string> {
  const { store, connection } = runtime;
  const daemon = connection.daemonId;
  const query = useMemo(() => ferretQuery(ferret), [ferret]);
  const held = () => store.list(daemon, query);
  const list = useSyncExternalStore(store.subscribe, held, held);
  return useMemo(() => new Map(list.rows.map(row => [row.ref.slice(1), row.title] as const)), [list]);
}

function Cards({
  runtime,
  ferret,
  text,
  reply,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string;
  readonly text: string;
  readonly reply: NonNullable<ReturnType<typeof readOwnerReply>>;
}) {
  const held = useHeldTitles(runtime, ferret);
  return <OwnerReplyCards reply={reply} text={text} titleOf={id => held.get(id)} />;
}

export function createAgendaMessagePanel(runtime: AgendaRuntime) {
  return function AgendaMessagePanel({ subject, entry, fallback, by, frame }: RowBodyPanelProps) {
    const text = entry?.text;
    // A text the Board wrote is read ONLY with the Board's own reader, and only to be drawn through the row the chat gave: a Board line that
    // begins like the owner's reply (`^A12 …`) is never the owner's words. Anything else the Board wrote stays the chat's grey line.
    const reply = useMemo(
      () => (text === undefined ? undefined : by === 'board' ? readBoardPress(text) : readOwnerReply(text)),
      [text, by],
    );
    if (fallback === undefined) return null;
    if (subject === undefined || text === undefined || reply === undefined) return <>{fallback}</>;
    const cards = <Cards ferret={subject} reply={reply} runtime={runtime} text={text} />;
    if (by !== 'board') return cards;
    return frame === undefined ? <>{fallback}</> : <>{frame(cards) as ReactNode}</>;
  };
}
