/**
 * THE CARDS THE REQUESTS MODAL LISTS, READ FOR THE FIRST PAGE: every kind registered on this machine (`useRequestKinds`) is
 * listed once on open and again whenever THAT kind says it changed. At most one read of a kind is out, a change meanwhile
 * marks it dirty and it is read once more, and what a kind last listed stays while the next read is out. No timer: the
 * modal's own 3-second poll is for a card on screen, not for a page. When the computer comes back after a gap, or the tab is shown
 * again (`useAnswersSince`), a kind that failed or whose read left before that is read again, and `old` says so until it is.
 */
import { isOfNow, type RequestCard, type RequestKind, useAnswersSince, useRequestKinds } from '@ferretry/app';
import { isStepUpRefusal } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { kindLeftAt, listKind } from '../requests/kind-reads.ts';

export type RequestCardsRead =
  | { readonly status: 'reading' }
  /**
   * Cards that exist are shown at once, whatever the other kinds are doing. `unchecked` is how many kinds could NOT be read (their
   * cards, if any, are not here): a page that says "nothing" never counts them as none. 0 when every kind answered. `confirm` is how
   * many the machine shows once the person confirms with the passkey: they are fine, and trying again without it never helps.
   * `reading` is how many kinds have not answered yet: while it is above 0 nothing is final.
   */
  | {
      readonly status: 'ready';
      readonly cards: readonly RequestCard[];
      readonly unchecked: number;
      readonly confirm: number;
      readonly reading: number;
    }
  /** No card to show, and at least one kind could not be read or waits for the passkey (none is still being read). */
  | { readonly status: 'failed'; readonly unchecked: number; readonly confirm: number };

/**
 * What the kinds, as they stand, say. With a card it is "ready" at once; with none it is reading while any kind is still being read,
 * failed when one could not be read (or waits for the passkey), and an empty "ready" only when EVERY kind answered with none.
 */
function readOf(states: readonly KindState[]): RequestCardsRead {
  if (states.length === 0) return { status: 'ready', cards: [], unchecked: 0, confirm: 0, reading: 0 };
  const cards = states.flatMap(state => state.cards ?? []);
  const unchecked = states.filter(state => state.failed === 'unread').length;
  const confirm = states.filter(state => state.failed === 'confirm').length;
  const reading = states.filter(state => state.cards === undefined && state.failed === undefined).length;
  if (cards.length > 0) return { status: 'ready', cards, unchecked, confirm, reading };
  if (reading > 0) return { status: 'reading' };
  return unchecked + confirm > 0
    ? { status: 'failed', unchecked, confirm }
    : { status: 'ready', cards: [], unchecked: 0, confirm: 0, reading: 0 };
}

/** Gate's codes for "this device may not see that", for good (`grantRefusalCode`). */
const NOT_FOR_THIS_DEVICE: ReadonlySet<unknown> = new Set(['grant_not_granted', 'grant_device_not_granted']);

/**
 * The machine never shows these cards to this device (one that only reads and chats): for it there are none, and trying again could never
 * help. ONLY that clear answer counts. A device that must unlock first, a machine that cannot say, or no answer stays "could not be read":
 * something may be waiting.
 */
const notForThisDevice = (reason: unknown): boolean =>
  typeof reason === 'object' &&
  reason !== null &&
  (reason as { readonly status?: unknown }).status === 403 &&
  NOT_FOR_THIS_DEVICE.has((reason as { readonly code?: unknown }).code);

interface KindState {
  cards: readonly RequestCard[] | undefined;
  /** Why the last read gave nothing: the machine wants the passkey first, or anything else. */
  failed: 'confirm' | 'unread' | undefined;
  /** When the read that gave `cards` was sent (epoch ms); `undefined` if none has answered. */
  leftAt?: number | undefined;
  /** When the read that is out, or was last, was sent. */
  sentAt?: number | undefined;
  inFlight: boolean;
  dirty: boolean;
}

export function useRequestCards(
  daemon: string,
  enabled: boolean,
): RequestCardsRead & {
  /** Reads the kinds that failed once more, and says when all of them are over whether one still waits for the passkey. */
  readonly retry: () => Promise<boolean>;
  /** A kind's answer is not of now (`useAnswersSince`): lines may stand, the all-clear may not. */
  readonly old: boolean;
  /** How many kinds of card this answer is made of: a number worked out from it holds for the same kinds only. */
  readonly kinds: number;
  /** Some kinds are not here because their part of the app is closed on this machine: something may wait there, and trying again cannot help. */
  readonly closed: boolean;
} {
  const kinds = useRequestKinds(daemon);
  const [read, setRead] = useState<RequestCardsRead>({ status: 'reading' });
  const again = useRef<() => Promise<boolean>>(async () => false);
  const retry = useCallback(() => again.current(), []);
  // This visit, or a return (the computer came back, the tab was shown again): a kind whose last read failed or left before it is read
  // again (no timer, no poll). The first value is the opening, whose reads are already out.
  const since = useAnswersSince();
  const latestSince = useRef(since);
  latestSince.current = since;
  const opened = useRef(since);
  const held = useRef<ReadonlyMap<RequestKind, KindState>>(new Map());
  const back = useRef<(since: number) => void>(() => undefined);
  useEffect(() => {
    if (since !== opened.current) back.current(since);
  }, [since]);
  useEffect(() => {
    if (!enabled) {
      setRead({ status: 'reading' });
      return undefined;
    }
    const states = new Map<RequestKind, KindState>();
    let alive = true;
    const publish = (): void => {
      if (!alive) return;
      setRead(readOf([...states.values()]));
    };
    const readKind = async (kind: RequestKind, fresh = true): Promise<void> => {
      const state = states.get(kind) as KindState;
      if (state.inFlight) {
        state.dirty = true;
        return;
      }
      state.inFlight = true;
      state.dirty = false;
      const asked = Date.now();
      const listed = listKind(kind, { fresh }).catch((reason: unknown): readonly RequestCard[] => {
        if (notForThisDevice(reason)) return [];
        throw reason;
      });
      // A read that was joined, or an answer that is reused, left before this place asked.
      state.sentAt = fresh ? asked : (kindLeftAt(kind) ?? asked);
      await listed.then(
        async cards => {
          state.inFlight = false;
          state.cards = cards;
          state.failed = undefined;
          state.leftAt = state.sentAt;
          publish();
          if (state.dirty || (!fresh && !isOfNow(state.leftAt, latestSince.current))) await readKind(kind, true);
        },
        async (reason: unknown) => {
          state.inFlight = false;
          state.failed = isStepUpRefusal(reason) ? 'confirm' : 'unread';
          publish();
          if (state.dirty) await readKind(kind, true);
        },
      );
    };
    for (const kind of kinds) states.set(kind, { cards: undefined, failed: undefined, inFlight: false, dirty: false });
    const stops = kinds.map(kind => kind.subscribe?.(() => void readKind(kind)));
    for (const kind of kinds) void readKind(kind, false);
    publish();
    again.current = async () => {
      await Promise.all([...states].map(([kind, state]) => (state.failed === undefined ? undefined : readKind(kind))));
      return alive && [...states.values()].some(state => state.failed === 'confirm');
    };
    held.current = states;
    back.current = from => {
      for (const [kind, state] of states) {
        const sent = state.inFlight || state.failed === undefined ? state.sentAt : undefined;
        if (!isOfNow(sent, from)) void readKind(kind, true);
      }
    };
    return () => {
      alive = false;
      again.current = async () => false;
      back.current = () => undefined;
      for (const stop of stops) stop?.();
    };
  }, [kinds, enabled]);
  const old = [...held.current.values()].some(state => state.cards !== undefined && !isOfNow(state.leftAt, since));
  return { ...read, retry, old, kinds: held.current.size, closed: kinds.some(kind => kind.closed === true) };
}
