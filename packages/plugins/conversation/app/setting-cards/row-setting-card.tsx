/**
 * THE DOOR TO THE SETTING CARD FROM A TRANSCRIPT ROW. Light on purpose: it only decides whether this row asked for a setting
 * and keeps the card's place while the card's own chunk is fetched. The card (`setting-card.tsx`: its lines, its kept-changes
 * record, the app's setting bindings it reads) is loaded by `import()` only when a row has a setting command, so no chat pays
 * for it in its first load (a size test holds the first load to a limit).
 *
 * THE PLACE IS KEPT: while the chunk comes, the row holds the height a card has (`.fy-setting-reserve`), so the chat does not
 * jump when the card draws. A chunk that cannot be fetched is one "Could not load the setting card" line with Reload, not a blank chat.
 */
import { useMemo } from 'react';
import { lazyPiece } from '../lazy-piece.tsx';
import { rowFyCommands, useRowSlotPlace } from '../chat/row-slots.tsx';
import type { TranscriptEntry } from '../chat/transcript-entries.ts';
import type { ConversationRowFyCommand } from '../../contract/index.ts';

interface RequestProps {
  readonly commands: readonly ConversationRowFyCommand[];
  readonly saidAt: number | undefined;
  readonly daemon: string;
  readonly ferret: string;
}

export const LazySettingRequestCard = lazyPiece<RequestProps>(
  () => import('./setting-card.tsx').then(module => ({ default: module.SettingRequestCard })),
  {
    what: 'the setting card',
    fallback: <div aria-hidden="true" className="fy-setting-reserve" data-transcript-density="chrome" />,
  },
);

/** A command the card can draw something for: not one still running, and not one that failed with nothing else beside it. */
const drawable = (command: ConversationRowFyCommand): boolean =>
  command.state !== 'running' && !(command.alone && command.state === 'failed');

/** The card of one transcript row, inside a chat that said which ferret it draws; nothing for a row that asked for none. */
export function RowSettingCard({ entry }: { readonly entry: TranscriptEntry }) {
  const place = useRowSlotPlace();
  const commands = useMemo(() => rowFyCommands(entry).filter(command => command.words[0] === 'setting'), [entry]);
  if (place === null || !commands.some(drawable)) return null;
  return <LazySettingRequestCard commands={commands} saidAt={entry.at} {...place} />;
}
