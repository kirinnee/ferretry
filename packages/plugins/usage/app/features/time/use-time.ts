import { useDocumentVisible } from '@ferretry/app/ui';
import { isGrantRefusal } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TimeAnalysis, TimeCalls, TimePack, TimePackCalls } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';
import { feedConnected, listenFor, PacedLoop, readFailed, readOk, restingWait } from '../live/paced-loop.ts';
import { sameAnswer } from '../live/same-answer.ts';
import {
  fetchCalls,
  fetchPack,
  fetchPackCalls,
  fetchTime,
  packWasUnchanged,
  type TimeWindowQuery,
} from './time-api.ts';
import { isPartialCalls, isPartialPack, isPartialPackCalls, isPartialTime } from './partial-answer.ts';

type Read<T> =
  | { readonly kind: 'loading'; readonly previous: T | undefined }
  /** `since` is when this page was last read, set only when a later read failed and this page is the last good one. */
  | { readonly kind: 'ready'; readonly analysis: T; readonly since?: number }
  | { readonly kind: 'refused'; readonly why: string; readonly busy: boolean };

/** Why a read failed, in a sentence a person can act on. A daemon that is busy says so and is asked again. */
function timeRefusal(error: unknown): { why: string; busy: boolean } {
  const refusal = callRefusal(error);
  // A daemon that is busy says so in one sentence of ours, whatever words it used: the page asks again by itself.
  if (refusal?.code?.endsWith('_busy') === true)
    return { why: 'The machine is busy reading another ferret. Try again in a moment.', busy: true };
  if (refusal !== undefined) return { why: refusal.message, busy: false };
  return {
    why: error instanceof Error ? `The daemon's answer could not be read: ${error.message}` : 'The read failed.',
    busy: false,
  };
}

/** A live ferret is read again this often, as Context does; one that has stopped is looked at less often. */
const LIVE_POLL_MS = 5_000;
const IDLE_POLL_MS = 30_000;
/** The command tree over a pack is no live clock: it adds up every ferret's commands, so it is read again this often, running ferrets or not. */
const PACK_CALLS_POLL_MS = 30_000;
/** A window the person is still moving is not asked for until it has been still this long. */
const WINDOW_SETTLE_MS = 350;

/**
 * One answer that is read when `key` changes, when it is shown and on `reload`, and again while it is shown. While a read is
 * under way the last answer stays on screen, and one that fails once keeps the page it had. `load` must be stable per `key`.
 *
 * The reads are paced by one `PacedLoop` (live/paced-loop.ts): the daemon's "something moved" event asks for the next one (at most
 * one per 2.5 s, one at a time) brings the next one forward. Events only make a page FASTER: while a ferret on it runs the timer
 * keeps today's rhythm (5 s), feed or no feed; a minute is only for a page where nothing runs and the feed is connected. `events`
 * is the client to listen through; a read with no events (the command tree over a pack) is timer-only.
 * `unchanged` says when a read brought nothing new (its own 304, or the same answer): two in a row slow an event page to 5 s.
 */
function useLiveRead<T>(
  key: string,
  load: (signal: AbortSignal, press: boolean) => Promise<T>,
  isLive: (answer: T) => boolean,
  /** The answer is only part of the picture: read again after 5 s. Required, so no page can forget it. */
  isPartial: (answer: T) => boolean,
  shown: boolean,
  pollMs: number | undefined = undefined,
  events: UsageClient | undefined = undefined,
  held: ((answer: T) => boolean) | undefined = undefined,
) {
  const [read, setRead] = useState<Read<T>>({ kind: 'loading', previous: undefined });
  const latest = useRef<{ readonly key: string; readonly analysis: T; readonly readAt: number } | undefined>(undefined);
  const [round, setRound] = useState(0);
  // Which round the last read was made for: "Try again" starts a new one, and the effect below is re-run by it.
  const readRound = useRef(0);
  // The round whose first read was made: Try again is a read the person asked for, and is whole, once; polls are not.
  const pressedRound = useRef(0);
  const visible = useDocumentVisible() && shown;
  useEffect(() => {
    if (!visible || key === '') return;
    readRound.current = round;
    setRead({ kind: 'loading', previous: latest.current?.key === key ? latest.current.analysis : undefined });
    let live = true;
    const loop = new PacedLoop({
      costly: held === undefined,
      // An event read that found nothing new may have come before the daemon re-read the file: one more read, a gap later.
      confirmUnchanged: true,
      fallbackMs: () =>
        // Events only make a page FASTER: while a ferret on it runs the timer keeps today's rhythm, feed or no feed (a long command
        // writes no line, so no event); the slow minute is for a page where nothing runs.
        pollMs ??
        restingWait({
          running: live,
          connected: events !== undefined && feedConnected(events),
          runningMs: LIVE_POLL_MS,
          idleMs: IDLE_POLL_MS,
        }),
      read: async signal => {
        const press = round !== pressedRound.current;
        pressedRound.current = round;
        try {
          const analysis = await load(signal, press);
          if (signal.aborted) return readOk(false, false);
          const before = latest.current?.key === key ? latest.current.analysis : undefined;
          const changed = held === undefined ? before === undefined || !sameAnswer(before, analysis) : !held(analysis);
          latest.current = { key, analysis, readAt: Date.now() };
          live = isLive(analysis);
          // The same answer is not drawn again: nothing redraws, focus and scroll stay. A ferret still running is drawn each read:
          // the growing end of its last bar is the page's own clock, not a change the daemon says.
          if (changed || before === undefined || live) setRead({ kind: 'ready', analysis });
          else
            setRead(current =>
              current.kind === 'ready' && current.since === undefined ? current : { kind: 'ready', analysis },
            );
          return readOk(changed, isPartial(analysis));
        } catch (error: unknown) {
          if (signal.aborted) return readOk(false, false);
          const refusal = timeRefusal(error);
          // A right TAKEN AWAY (the grant) means what was read may not stay on screen: the sentence replaces it. A failure of any
          // other kind, an unlock that ran out included, keeps the page and says since when.
          if (isGrantRefusal(error)) {
            latest.current = undefined;
            setRead({ kind: 'refused', ...refusal });
            return readFailed;
          }
          const page = latest.current?.key === key ? latest.current : undefined;
          // A busy daemon is asked again; the page it had stays up meanwhile, unmarked: it is a moment, not a fault.
          if (refusal.busy && page !== undefined) return readFailed;
          // One failed read keeps the last good page and says since when it is old. The error page is for one never read.
          if (page !== undefined) setRead({ kind: 'ready', analysis: page.analysis, since: page.readAt });
          else setRead({ kind: 'refused', ...refusal });
          return readFailed;
        }
      },
    });
    loop.start();
    const stop = events === undefined ? undefined : listenFor(events, loop);
    return () => {
      stop?.();
      loop.stop();
    };
  }, [key, load, round, visible, pollMs, isLive, isPartial, events, held]);
  const reload = useCallback(() => setRound(previous => previous + 1), []);
  return { read, reload };
}

const timeLive = (analysis: TimeAnalysis): boolean => analysis.live;
const packLive = (pack: TimePack): boolean => pack.lanes.some(lane => lane.live);
/** The daemon says whether the ferret is still running; a stopped one is read rarely, as Time is. */
const callsLive = (calls: TimeCalls): boolean => calls.live;

const packCallsLive = (calls: TimePackCalls): boolean => calls.live;

/** The command tree over the pack under one ferret, read only while the section that draws it is open (`shown`). */
export function usePackCallsAnalysis(client: UsageClient, ferret: string, shown: boolean, pollMs?: number) {
  const load = useCallback(
    async (signal: AbortSignal) => await fetchPackCalls(client, ferret, signal),
    [client, ferret],
  );
  return useLiveRead(
    `pack-calls:${ferret}`,
    load,
    packCallsLive,
    isPartialPackCalls,
    shown,
    pollMs ?? PACK_CALLS_POLL_MS,
  );
}

/** The calls of one ferret, read only while the Calls view is shown. A ferret still running is read again as Time is. */
export function useCallsAnalysis(client: UsageClient, ferret: string, shown: boolean, pollMs?: number) {
  const load = useCallback(async (signal: AbortSignal) => await fetchCalls(client, ferret, signal), [client, ferret]);
  return useLiveRead(ferret, load, callsLive, isPartialCalls, shown, pollMs, client);
}

/** The whole timeline of one ferret. */
export function useTimeAnalysis(
  client: UsageClient,
  ferret: string,
  shown: boolean,
  pollMs: number | undefined = undefined,
  /** Ask for the exact sum too: only while a section that draws it is open. */
  breakdown = false,
) {
  const load = useCallback(
    async (signal: AbortSignal) => await fetchTime(client, ferret, undefined, signal, breakdown),
    [client, ferret, breakdown],
  );
  return useLiveRead(ferret, load, timeLive, isPartialTime, shown, pollMs, client);
}

/** The pack under one ferret, read only while it is asked for (`shown`). */
export function usePackAnalysis(
  client: UsageClient,
  ferret: string,
  shown: boolean,
  pollMs?: number,
  /** Ask for each lane's exact sum too: only while a section that draws it is open. */
  breakdown = false,
) {
  const load = useCallback(
    async (signal: AbortSignal, press: boolean) => await fetchPack(client, ferret, signal, press, breakdown),
    [client, ferret, breakdown],
  );
  return useLiveRead(ferret, load, packLive, isPartialPack, shown, pollMs, client, packWasUnchanged);
}

/**
 * A finer read of the part of the timeline on screen. The window is asked for once it has been still for a moment, and again
 * whenever the whole picture is read again; the answer for the last window stays until the next one arrives, so the picture
 * never blanks while the person zooms. `undefined` while the whole picture is the one to show.
 */
export function useWindowRead(
  client: UsageClient,
  ferret: string,
  window: TimeWindowQuery | undefined,
  refreshedAt: string | undefined,
  shown: boolean,
): TimeAnalysis | undefined {
  const [settled, setSettled] = useState(window);
  const [answer, setAnswer] = useState<{ readonly ferret: string; readonly analysis: TimeAnalysis } | undefined>(
    undefined,
  );
  const from = window?.from;
  const to = window?.to;
  useEffect(() => {
    if (from === undefined || to === undefined) {
      setSettled(undefined);
      return;
    }
    const timer = setTimeout(() => setSettled({ from, to }), WINDOW_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [from, to]);
  const settledFrom = settled?.from;
  const settledTo = settled?.to;
  useEffect(() => {
    if (!shown || ferret === '' || settledFrom === undefined || settledTo === undefined || refreshedAt === undefined)
      return;
    const controller = new AbortController();
    fetchTime(client, ferret, { from: settledFrom, to: settledTo }, controller.signal).then(
      analysis => {
        if (!controller.signal.aborted) setAnswer({ ferret, analysis });
      },
      () => undefined,
    );
    return () => controller.abort();
    // `refreshedAt` is only a reason to ask again: the whole picture was read afresh.
  }, [client, ferret, settledFrom, settledTo, refreshedAt, shown]);
  // An answer about another ferret is never shown for this one.
  return window === undefined || answer?.ferret !== ferret ? undefined : answer.analysis;
}
