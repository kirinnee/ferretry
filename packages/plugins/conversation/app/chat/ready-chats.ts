/**
 * CHATS KEPT READY. The chats a person talks in, on the machine they look at, are followed before they are opened: the first words and
 * the last ones stand at the press, and nothing has to be caught up.
 *
 * - Only a person's own kind of ferret (`interactive`) that runs. Not one that works by itself, and none that ended.
 * - The newest first, at most {@link READY_CHATS}, one after the other: the next is asked for when the last one stands.
 * - Over the one connection of the machine (Device Sync), which sends only what is new. No request is made for it, and nothing is kept
 *   that an opened chat does not keep: the same copy, under the same bounds, wiped by the same wipe.
 * - From a quiet moment on, and never for somebody who asked their browser to save data.
 */
import { type BackgroundViewProps, type DeviceSync, useDeviceSync, useOptionalRouter, useQuietMoment } from '@ferretry/app';
import { FerretIdSchema, FleetRowSchema, fromFleetRow, type ListedFerret } from '@ferretry/core-ferrets/contract';
import { useEffect } from 'react';
import { readConversationRows } from './conversation-rows.ts';

/** How many chats stand ready. */
export const READY_CHATS = 6;
/** A chat that stands ready is let go only when this many are newer, so that two ferrets at work do not push each other out by turns. */
const LET_GO_AFTER = READY_CHATS * 2;

const FLEET = 'fleet:rows';

/** The ferrets of the list that a chat is kept for, the one that moved last first. */
function talkedWith(document: unknown): readonly string[] {
  if (typeof document !== 'object' || document === null) return [];
  const ferrets = Object.entries(document).flatMap(([id, raw]): ListedFerret[] => {
    const row = FleetRowSchema.safeParse(raw);
    return row.success && FerretIdSchema.safeParse(id).success ? [fromFleetRow(id, row.data)] : [];
  });
  return ferrets
    .filter(ferret => ferret.mode === 'interactive' && ferret.state !== 'stopped')
    .sort((a, b) => Date.parse(b.stateAt) - Date.parse(a.stateAt))
    .map(ferret => ferret.id);
}

/** A list document with rows of which not one can be read is no list. */
const readable = (document: unknown): boolean =>
  typeof document === 'object' &&
  document !== null &&
  !Array.isArray(document) &&
  (Object.keys(document).length === 0 || Object.values(document).some(row => FleetRowSchema.safeParse(row).success));

/** Keeps the chats of one machine ready until the returned function is called. */
export function keepChatsReady(sync: DeviceSync): () => void {
  sync.register('fleet', readable);
  sync.register('conversation', value => readConversationRows(value) !== undefined);
  const { store } = sync;
  const ready = new Map<string, () => void>();
  let document: unknown;
  let order: readonly string[] = [];
  const release = sync.acquire();
  const leaveFleet = store.follow(FLEET);

  /** An answer has come for every chat asked for so far (its rows, or that there are none). */
  const standing = (): boolean => [...ready.keys()].every(id => store.get(`conversation:${id}`)?.status !== 'loading');

  const look = (): void => {
    const next = store.get(FLEET)?.value;
    if (next !== document) {
      document = next;
      order = talkedWith(next);
      for (const [id, leave] of ready) {
        if (order.indexOf(id) !== -1 && order.indexOf(id) < LET_GO_AFTER) continue;
        ready.delete(id);
        leave();
      }
    }
    // One at a time: what a person presses meanwhile does not wait behind six pages.
    if (ready.size >= READY_CHATS || store.connection() !== 'live' || !standing()) return;
    const id = order.slice(0, READY_CHATS).find(each => !ready.has(each));
    if (id === undefined) return;
    try {
      ready.set(id, store.follow(`conversation:${id}`));
    } catch (error) {
      // The device follows as many objects as it may: what is on screen goes first, and this chat is read when it is opened.
      if (!(error instanceof RangeError)) throw error;
    }
  };
  const cancel = store.subscribe(look);
  look();
  return () => {
    cancel();
    for (const leave of ready.values()) leave();
    ready.clear();
    leaveFleet();
    release();
  };
}

/** The machine a page shows. */
const machineOf = (route: object | undefined): string | undefined =>
  route !== undefined && 'daemon' in route && typeof route.daemon === 'string' ? route.daemon : undefined;

/** Mounted once for each paired machine; it draws nothing, and does something for the one on screen alone. */
export function ReadyChatsHost({ daemon }: BackgroundViewProps): null {
  const shown = machineOf(useOptionalRouter()?.route) === daemon;
  const sync = useDeviceSync(shown ? daemon : undefined);
  const quiet = useQuietMoment(daemon);
  useEffect(() => (quiet && sync !== undefined && sync.mode() === 'sync' ? keepChatsReady(sync) : undefined), [quiet, sync]);
  return null;
}
