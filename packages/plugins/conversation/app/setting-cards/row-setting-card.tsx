/**
 * THE DOOR TO THE SETTING CARD FROM A TRANSCRIPT ROW. Light on purpose: it only decides whether this row asked for a setting
 * and keeps the card's place while the card's own chunk is fetched. The card (`setting-card.tsx`: its lines, its kept-changes
 * record, the app's setting bindings it reads) is loaded by `import()` only when a row has a setting command, so no chat pays
 * for it in its first load (a size test holds the first load to a limit).
 *
 * THE PLACE IS KEPT: while the chunk comes, the row holds the height a card has (`.fy-setting-reserve`), so the chat does not
 * jump when the card draws. A chunk that cannot be fetched is one "Could not load the setting card" line with Reload, not a blank chat.
 */
import { useSettingsHere } from '@ferretry/app';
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
    what: 'the setting box',
    fallback: <div aria-hidden="true" className="fy-setting-reserve" />,
  },
);

/** A command the card can draw something for: not one still running, and not one that failed with nothing else beside it. */
const drawable = (command: ConversationRowFyCommand): boolean =>
  command.state !== 'running' && !(command.alone && command.state === 'failed');

/**
 * Whether any word after `fy setting set` names a setting this app has. A row that names none (a setting of a plugin this app does not
 * have, a typo) draws no card, so it must not hold a place for one either: the place would be kept for a moment and then dropped,
 * and the chat would jump once. A false "known" only keeps today's short empty place.
 */
export const namesAKnownSetting = (commands: readonly ConversationRowFyCommand[], known: readonly string[]): boolean =>
  commands.some(command => command.words.slice(2).some(word => known.includes(word)));

/** The card of one transcript row, inside a chat that said which ferret it draws; nothing for a row that asked for none. */
export function RowSettingCard({ entry }: { readonly entry: TranscriptEntry }) {
  const place = useRowSlotPlace();
  const known = useSettingsHere(place?.daemon).map(here => here.decl.name);
  const commands = useMemo(() => rowFyCommands(entry).filter(command => command.words[0] === 'setting'), [entry]);
  if (place === null || !commands.some(drawable) || !namesAKnownSetting(commands, known)) return null;
  return <LazySettingRequestCard commands={commands} saidAt={entry.at} {...place} />;
}
