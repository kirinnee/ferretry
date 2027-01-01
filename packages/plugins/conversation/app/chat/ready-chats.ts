/**
 * CHATS KEPT READY. The chats a person talks in, on the machine they look at, are followed before they are opened: the first words and
 * the last ones stand at the press, and nothing has to be caught up.
 *
 * - Only a person's own kind of ferret (`interactive`) that runs. Not one that works by itself, and none that ended.
 * - At most {@link READY_CHATS}, one after the other: the next is asked for when the last one stands. First the chats that were opened last on
 *   this page ({@link OPENED_CHATS}), then the ferrets that moved last: where many write all the time, the one a person comes back to would
 *   otherwise never be among them. A reload forgets what was opened.
 * - Over the one connection of the machine (Device Sync), which sends only what is new. No request is made for it, and nothing is kept
 *   that an opened chat does not keep: the same copy, under the same bounds, wiped by the same wipe.
 * - From a quiet moment on, and never for somebody who asked their browser to save data.
 * - Only while the page is seen. Each new row of a followed chat is a message on the way here, which a relay counts, and a page left open behind
 *   another would bring six ferrets at work all night. What came stays and is shown at once; seen again, the same chats are followed again from
 *   that moment on and bring only what is new. One after the other there too: a chat pressed then has at most one other before it on the line.
 */
import {
  type BackgroundViewProps,
  type DeviceSync,
  useDeviceSync,
  useOptionalRouter,
  useQuietMoment,
} from '@ferretry/app';
import { FerretIdSchema, FleetRowSchema, fromFleetRow, type ListedFerret } from '@ferretry/core-ferrets/contract';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { readConversationRows } from './conversation-rows.ts';

/** How many chats stand ready. */
export const READY_CHATS = 6;
/** How many of them may be chats that were opened before; the other places are for the ferrets that moved last. */
export const OPENED_CHATS = 4;
/** A chat that stands ready is let go only when this many are newer, so that two ferrets at work do not push each other out by turns. */
const LET_GO_AFTER = READY_CHATS * 2;

const FLEET = 'fleet:rows';

type FleetRow = NonNullable<ReturnType<typeof FleetRowSchema.safeParse>['data']>;
/** What a row said, by the row: a list that comes anew holds the rows that did not change as the same objects, and each is read once. */
const said = new WeakMap<object, FleetRow | null>();
const rowOf = (raw: unknown): FleetRow | null => {
  if (typeof raw !== 'object' || raw === null) return null;
  const known = said.get(raw);
  if (known !== undefined) return known;
  const row = FleetRowSchema.safeParse(raw).data ?? null;
  said.set(raw, row);
  return row;
};

/** The ferrets of the list that a chat is kept for, the one that moved last first. */
function talkedWith(document: unknown): readonly string[] {
  if (typeof document !== 'object' || document === null) return [];
  const ferrets = Object.entries(document).flatMap(([id, raw]): ListedFerret[] => {
    const row = rowOf(raw);
    return row !== null && FerretIdSchema.safeParse(id).success ? [fromFleetRow(id, row)] : [];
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
  (Object.keys(document).length === 0 || Object.values(document).some(row => rowOf(row) !== null));

/** The chats opened before come first, in the order they were opened last; the rest stay as they are. */
const openedFirst = (ferrets: readonly string[], opened: readonly string[]): readonly string[] => {
  const mine = opened.filter(id => ferrets.includes(id));
  return [...mine, ...ferrets.filter(id => !mine.includes(id))];
};

/** Keeps the chats of one machine ready until the returned function is called. `opened` names the chats opened before, the last one first. */
export function keepChatsReady(sync: DeviceSync, opened: () => readonly string[] = () => []): () => void {
  sync.register('fleet', readable);
  sync.register('conversation', value => readConversationRows(value) !== undefined);
  const { store } = sync;
  const ready = new Map<string, () => void>();
  let document: unknown;
  let before: readonly string[] = [];
  let ferrets: readonly string[] = [];
  let order: readonly string[] = [];
  const release = sync.acquire();
  const leaveFleet = store.follow(FLEET);

  /**
   * Every chat asked for so far has its answer: what is new in it, or that there is nothing. Rows this device held before are none. The chat on
   * screen counts too, also one that is never kept ready (a ferret that works by itself): its page asks for it, and nothing goes beside it.
   */
  const standing = (): boolean =>
    [...before.slice(0, 1), ...ready.keys()].every(id => !store.awaited(`conversation:${id}`));

  const letGo = (id: string | undefined): void => {
    if (id === undefined) return;
    ready.get(id)?.();
    ready.delete(id);
  };

  const look = (): void => {
    const next = store.get(FLEET)?.value;
    if (next !== document || opened() !== before) {
      if (next !== document) ferrets = talkedWith(next);
      document = next;
      before = opened();
      order = openedFirst(ferrets, before);
      for (const id of [...ready.keys()]) if (!order.slice(0, LET_GO_AFTER).includes(id)) letGo(id);
      // A chat that was opened takes the place of the one that matters least; a ferret that only moved takes nobody's.
      const waits = before.some(id => order.includes(id) && !ready.has(id));
      if (waits && ready.size >= READY_CHATS) letGo(order.filter(id => ready.has(id)).at(-1));
    }
    // One at a time: what a person presses meanwhile does not wait behind six pages, and as the one opened last it is the next one here.
    while (ready.size < READY_CHATS && store.connection() === 'live' && standing()) {
      const id = order.slice(0, READY_CHATS).find(each => !ready.has(each));
      if (id === undefined) return;
      // Noted before it is followed: of a chat that was gone the store says inside that call that it is asked for anew, and that is heard here.
      ready.set(id, () => undefined);
      try {
        ready.set(id, store.follow(`conversation:${id}`));
      } catch (error) {
        ready.delete(id);
        // The device follows as many objects as it may: what is on screen goes first, and this chat is read when it is opened.
        if (error instanceof RangeError) return;
        throw error;
      }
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

/** The ferret whose page is shown. */
const ferretOf = (route: object | undefined): string | undefined => {
  if (route === undefined || !('params' in route) || typeof route.params !== 'object' || route.params === null)
    return undefined;
  return 'ferret' in route.params && typeof route.params.ferret === 'string' ? route.params.ferret : undefined;
};

const watchSeen = (look: () => void): (() => void) => {
  document.addEventListener('visibilitychange', look);
  return () => document.removeEventListener('visibilitychange', look);
};
/** Does anybody have this page in front of them? */
const isSeen = (): boolean => document.visibilityState !== 'hidden';

/** Mounted once for each paired machine; it draws nothing, and does something for the one on screen alone. */
export function ReadyChatsHost({ daemon }: BackgroundViewProps): null {
  const route = useOptionalRouter()?.route;
  const shown = machineOf(route) === daemon;
  const ferret = shown ? ferretOf(route) : undefined;
  const opened = useRef<readonly string[]>([]);
  useEffect(() => {
    if (ferret === undefined || opened.current[0] === ferret) return;
    opened.current = [ferret, ...opened.current.filter(id => id !== ferret)].slice(0, OPENED_CHATS);
  }, [ferret]);
  const sync = useDeviceSync(shown ? daemon : undefined);
  const quiet = useQuietMoment(daemon);
  const seen = useSyncExternalStore(watchSeen, isSeen);
  useEffect(() => {
    if (!quiet || !seen || sync === undefined || sync.mode() !== 'sync') return undefined;
    return keepChatsReady(sync, () => opened.current);
  }, [quiet, seen, sync]);
  return null;
}
