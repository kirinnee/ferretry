/**
 * THE INBOX IN THE HIGH PERFORMANCE MODE (D5b): text first.
 *
 * `GET /v1/agenda/open` (the roll-up) already carries every open item of every ferret on a machine, in pages, each with
 * its title (`subject`), body (`why`), ask and options, `askVersion`, `waitingSince` and `parked`: enough to draw and
 * answer a card. A ferret's whole board (`GET /v1/ferrets/:id/agenda`) adds the resolved records, the history and the
 * versions, and is over a megabyte for a lead. On a slow link the Inbox therefore reads ONLY the roll-up until an item
 * is opened, and draws each ferret's board from the roll-up's items; the board is read on the tap.
 *
 * The mode is the device's, read from Connections' contract port (never published here). Normal mode is unchanged.
 */

import { type AgendaItem, type AgendaListSnapshot, isMachineAgendaId } from '@ferretry/core-asks/contract';
import { type LinkMode, linkModePort } from '@ferretry/plugin-connections/contract';
import { useSyncExternalStore } from 'react';
import type { RollupSnapshot } from './agenda-rollup.ts';
import type { DaemonId } from './machine.ts';

const read = (): LinkMode => linkModePort().linkMode();

/** Whether this device is on a slow link right now; re-renders when the mode changes. */
export const useSaverMode = (): boolean =>
  useSyncExternalStore(linkModePort().subscribe, read, () => 'normal') === 'saver';

/** Whether this device is on a slow link now (outside React: the nav badge's reads). */
export const saverModeNow = (): boolean => read() === 'saver';

/** Calls `listener` when the mode changes; the returned function stops it. */
export const onSaverModeChange = (listener: () => void): (() => void) => linkModePort().subscribe(listener);

const EPOCH = '1970-01-01T00:00:00.000Z';

/**
 * One ferret's open items, from the roll-up, in the shape of a board the Inbox derives from: the items and nothing
 * else (no resolved records, no history). The board read on a tap replaces it.
 */
const boardOfRollup = (sessionId: string, items: readonly AgendaItem[]): AgendaListSnapshot => ({
  v: 1,
  sessionId,
  items: [...items],
  resolved: [],
  count: items.length,
  parseErrors: 0,
  updatedAt: items.reduce((latest, item) => (item.waitingSince > latest ? item.waitingSince : latest), EPOCH),
});

/**
 * A held board's items with the roll-up's laid over them. What can be ANSWERED (the ask's version and options) comes from
 * whichever read is newer for that item: the roll-up's item when its `askVersion` is higher than the board's (a ferret
 * replaced the ask and the board's refresh has not landed, or failed), the board's own item otherwise. An item only the
 * roll-up lists is new; one only the board lists stays until the board itself says otherwise. The board keeps what only
 * it carries: its resolved records, history and versions.
 */
const withRolledItems = (board: AgendaListSnapshot, rolled: readonly AgendaItem[]): AgendaListSnapshot => {
  const heldItems = new Map(board.items.map(item => [item.id, item]));
  const rolledIds = new Set(rolled.map(item => item.id));
  const fresher = rolled.map(item => {
    const held = heldItems.get(item.id);
    return held !== undefined && (held.askVersion ?? 1) >= (item.askVersion ?? 1) ? held : item;
  });
  const items = [...fresher, ...board.items.filter(item => !rolledIds.has(item.id))];
  return { ...board, items, count: items.length };
};

/**
 * The board the Inbox derives a ferret's items from. Outside the mode it is `held`, and until a ferret's board has landed
 * its items from the roll-up: the roll-up is small and answers first, so the Inbox lists what waits on the owner as soon
 * as it does, and the board (its resolved records, history and versions) replaces it when it lands. In the mode it is the
 * roll-up's items (a roll-up read to the end that does not list a ferret says it has no open items), and when this
 * device also holds the ferret's board, the board's records under the freshest actionable item of the two
 * (`withRolledItems`): a held board never hides a newer roll-up.
 */
export const boardWithRollup =
  (
    held: (daemonId: DaemonId, sessionId: string) => AgendaListSnapshot | undefined,
    rollup: RollupSnapshot,
    saver: boolean,
  ) =>
  (daemonId: DaemonId, sessionId: string): AgendaListSnapshot | undefined => {
    const board = held(daemonId, sessionId);
    if (isMachineAgendaId(sessionId)) return board;
    const rolled = rollup.boards.get(daemonId)?.get(sessionId);
    if (!saver) return board ?? (rolled === undefined ? undefined : boardOfRollup(sessionId, rolled));
    if (board !== undefined) return rolled === undefined ? board : withRolledItems(board, rolled);
    if (rolled !== undefined) return boardOfRollup(sessionId, rolled);
    return rollup.complete.has(daemonId) ? boardOfRollup(sessionId, []) : undefined;
  };
