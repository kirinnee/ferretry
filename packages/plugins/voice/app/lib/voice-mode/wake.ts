import { useCallback, useEffect, useRef, useState } from 'react';
import type { StreamState } from '../../../contract/index.ts';
import type { VoiceStreamHandle } from '../stream/voice-stream.ts';

/**
 * HANDS-FREE (V-7): what keeps voice mode usable with the phone in a pocket or on a desk.
 *
 *  - the Screen Wake Lock, held while voice mode is on (asked for again when the page comes back, released on End; a browser
 *    without one, or one that refuses, simply gets nothing);
 *  - the idle watcher behind the pocket view (ten seconds with no touch; never on a desktop's fine pointer);
 *  - "Data used" for this voice session, from the stream's own byte counters;
 *  - the page-went-hidden notice (iOS stops the microphone in the background).
 *
 * The pure parts take their browser objects as arguments, so a suite drives them without a browser.
 */

/** How long with no touch before the screen goes to the pocket view. */
export const POCKET_AFTER_MS = 10_000;

/** How often "Data used" is re-read from the stream's counters. */
const DATA_POLL_MS = 1_000;

// --- Screen Wake Lock ---------------------------------------------------------------------------------------------------

interface WakeSentinelLike {
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

/** The part of `navigator` the wake lock needs. */
export interface WakeNavigator {
  readonly wakeLock?: { request(type: 'screen'): Promise<WakeSentinelLike> };
}

/** The part of `document` the wake lock needs. */
export interface WakeDocument {
  readonly visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

const ignore = (): void => undefined;

/**
 * Holds the screen awake until the returned call is made. The browser lets go of a lock whenever the page is hidden, so it is
 * asked for again when the page is visible; a lock still being granted when this stops is let go the moment it arrives.
 */
export function holdScreenAwake(nav: WakeNavigator, doc: WakeDocument): () => void {
  let wanted = true;
  let held: WakeSentinelLike | null = null;
  let asking = false;

  const acquire = async (): Promise<void> => {
    const lock = nav.wakeLock;
    if (!wanted || lock === undefined || held !== null || asking || doc.visibilityState === 'hidden') return;
    asking = true;
    try {
      const got = await lock.request('screen');
      if (!wanted) {
        void got.release().catch(ignore);
        return;
      }
      held = got;
      got.addEventListener('release', () => {
        if (held === got) held = null;
      });
    } catch {
      // Refused (a low battery, a policy): voice mode works the same, the screen just may sleep.
    } finally {
      asking = false;
    }
  };

  const onVisibility = (): void => {
    if (doc.visibilityState === 'visible') void acquire();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  void acquire();

  return () => {
    wanted = false;
    doc.removeEventListener('visibilitychange', onVisibility);
    const sentinel = held;
    held = null;
    if (sentinel !== null) void sentinel.release().catch(ignore);
  };
}

// --- The pocket view's idle watcher -------------------------------------------------------------------------------------

export interface IdleTimers {
  set(run: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

interface IdleTarget {
  addEventListener(type: string, listener: (event: { target?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { target?: unknown }) => void): void;
}

export interface IdleWatch {
  readonly target: IdleTarget;
  readonly afterMs: number;
  readonly timers: IdleTimers;
  /** A touch the watcher should not count: the pocket view itself (it wakes from its own click, so the tap's click never lands beneath it) and its End. */
  readonly ignore?: (event: { target?: unknown }) => boolean;
  /** `true` once `afterMs` has passed with no touch, `false` when a touch ends that. Called on a change only. */
  readonly onChange: (idle: boolean) => void;
}

/** What counts as the person being there: a touch, a click or a key. */
const ACTIVITY = ['pointerdown', 'touchstart', 'keydown'] as const;

export interface IdleHandle {
  /** Removes every listener and timer. */
  readonly stop: () => void;
  /** Counts as a touch: ends idleness (if idle) and starts the quiet period again. */
  readonly wake: () => void;
}

export function watchIdle(watch: IdleWatch): IdleHandle {
  let idle = false;
  let timer: unknown;
  const arm = (): void => {
    if (timer !== undefined) watch.timers.clear(timer);
    timer = watch.timers.set(() => {
      timer = undefined;
      if (idle) return;
      idle = true;
      watch.onChange(true);
    }, watch.afterMs);
  };
  const wake = (): void => {
    if (idle) {
      idle = false;
      watch.onChange(false);
    }
    arm();
  };
  const onActivity = (event: { target?: unknown }): void => {
    if (watch.ignore?.(event) === true) return;
    wake();
  };
  for (const type of ACTIVITY) watch.target.addEventListener(type, onActivity);
  arm();
  return {
    wake,
    stop: () => {
      for (const type of ACTIVITY) watch.target.removeEventListener(type, onActivity);
      if (timer !== undefined) watch.timers.clear(timer);
      timer = undefined;
    },
  };
}

/** Whether the main pointer is a mouse or trackpad: a desktop, which never gets the pocket view. A page that cannot tell counts as one. */
export function finePointer(win: { matchMedia?: (query: string) => { matches: boolean } }): boolean {
  if (win.matchMedia === undefined) return true;
  return win.matchMedia('(pointer: fine)').matches;
}

// --- Words ------------------------------------------------------------------------------------------------------------------

/** Data used, counted the way a data plan counts (decimal): "54 KB", "1.3 MB", "12 MB", "2.4 GB". */
export function formatDataUsed(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(0, Math.round(bytes / 1_000))} KB`;
  if (bytes < 1_000_000_000) {
    const mb = bytes / 1_000_000;
    return mb < 10 ? `${mb.toFixed(1)} MB` : `${Math.round(mb)} MB`;
  }
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

const STATE_WORDS: Record<StreamState, string> = {
  loading: 'Starting',
  listening: 'Listening',
  hearing: 'Hearing',
  working: 'Working',
  muted: 'Muted',
};

/** The one word the pocket view shows for what the machine is doing. */
export const stateWord = (state: StreamState): string => STATE_WORDS[state];

// --- Hooks ------------------------------------------------------------------------------------------------------------------

/** Holds the screen awake while the calling component is mounted (voice mode is on). Nothing where there is no wake lock. */
export function useScreenAwake(): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof document === 'undefined') return undefined;
    return holdScreenAwake(navigator as unknown as WakeNavigator, document);
  }, []);
}

/**
 * Whether the pocket view is on (ten seconds with no touch on a touch screen; always false on a desktop), and the call that wakes
 * it. A tap on the pocket view does not wake it on `pointerdown`: the view would be gone before the tap's `click`, which would
 * then land on whatever lies beneath. The view wakes itself from its own click.
 */
export function usePocket(afterMs = POCKET_AFTER_MS): { readonly pocket: boolean; readonly wake: () => void } {
  const [pocket, setPocket] = useState(false);
  const watch = useRef<IdleHandle | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined' || finePointer(window)) return undefined;
    const handle = watchIdle({
      target: document,
      afterMs,
      timers: { set: (run, ms) => setTimeout(run, ms), clear: id => clearTimeout(id as ReturnType<typeof setTimeout>) },
      ignore: inPocket,
      onChange: setPocket,
    });
    watch.current = handle;
    return () => {
      watch.current = null;
      handle.stop();
    };
  }, [afterMs]);
  const wake = useCallback(() => watch.current?.wake(), []);
  return { pocket, wake };
}

/** Activity on the pocket view (its End included) is not the watcher's to hear: the view wakes from its own click, and End's click must reach End. */
function inPocket(event: { target?: unknown }): boolean {
  const target = event.target;
  return (
    typeof Element !== 'undefined' && target instanceof Element && target.closest('[data-voice-mode-pocket]') !== null
  );
}

/**
 * Bytes this voice session has moved (sent plus received), read from the stream once a second. A stream that is replaced (a
 * reopen after a drop) carries what the old one moved into the total, so it counts the session, not the stream.
 */
export function useDataUsed(stream: VoiceStreamHandle | null): number {
  const [total, setTotal] = useState(0);
  const carried = useRef(0);
  useEffect(() => {
    if (stream === null) return undefined;
    const used = (): number => stream.bytesSent() + stream.bytesReceived();
    const read = (): void => setTotal(carried.current + used());
    read();
    const timer = setInterval(read, DATA_POLL_MS);
    return () => {
      clearInterval(timer);
      carried.current += used();
    };
  }, [stream]);
  return total;
}

/** Whether the page has gone hidden (the phone locked, another app came forward) since voice mode started, and a way to dismiss that. */
export function usePageWasHidden(): readonly [boolean, () => void] {
  const [was, setWas] = useState(false);
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onChange = (): void => {
      if (document.visibilityState === 'hidden') setWas(true);
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return [was, () => setWas(false)];
}
