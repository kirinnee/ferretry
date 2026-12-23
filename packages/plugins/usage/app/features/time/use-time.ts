import { useDocumentVisible } from '@ferretry/app/ui';
import { isGrantRefusal } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TimeAnalysis, TimeCalls, TimePack, TimePackCalls } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';
import { fetchCalls, fetchPack, fetchPackCalls, fetchTime, type TimeWindowQuery } from './time-api.ts';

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
 */
function useLiveRead<T>(
  key: string,
  load: (signal: AbortSignal, press: boolean) => Promise<T>,
  isLive: (answer: T) => boolean,
  shown: boolean,
  pollMs: number | undefined = undefined,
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
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setRead({ kind: 'loading', previous: latest.current?.key === key ? latest.current.analysis : undefined });
    const run = (): void => {
      let next = pollMs ?? LIVE_POLL_MS;
      const press = round !== pressedRound.current;
      pressedRound.current = round;
      load(controller.signal, press)
        .then(
          analysis => {
            if (controller.signal.aborted) return;
            latest.current = { key, analysis, readAt: Date.now() };
            next = pollMs ?? (isLive(analysis) ? LIVE_POLL_MS : IDLE_POLL_MS);
            setRead({ kind: 'ready', analysis });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            const refusal = timeRefusal(error);
            // A right TAKEN AWAY (the grant) means what was read may not stay on screen: the sentence replaces it. A failure of any
            // other kind, an unlock that ran out included, keeps the page and says since when.
            if (isGrantRefusal(error)) {
              latest.current = undefined;
              setRead({ kind: 'refused', ...refusal });
              return;
            }
            const page = latest.current?.key === key ? latest.current : undefined;
            // A busy daemon is asked again; the page it had stays up meanwhile, unmarked: it is a moment, not a fault.
            if (refusal.busy && page !== undefined) return;
            // One failed read keeps the last good page and says since when it is old. The error page is for one never read.
            if (page !== undefined) setRead({ kind: 'ready', analysis: page.analysis, since: page.readAt });
            else setRead({ kind: 'refused', ...refusal });
          },
        )
        .finally(() => {
          if (!controller.signal.aborted) timer = setTimeout(run, next);
        });
    };
    run();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, load, round, visible, pollMs, isLive]);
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
  return useLiveRead(`pack-calls:${ferret}`, load, packCallsLive, shown, pollMs ?? PACK_CALLS_POLL_MS);
}

/** The calls of one ferret, read only while the Calls view is shown. A ferret still running is read again as Time is. */
export function useCallsAnalysis(client: UsageClient, ferret: string, shown: boolean, pollMs?: number) {
  const load = useCallback(async (signal: AbortSignal) => await fetchCalls(client, ferret, signal), [client, ferret]);
  return useLiveRead(ferret, load, callsLive, shown, pollMs);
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
  return useLiveRead(ferret, load, timeLive, shown, pollMs);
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
  return useLiveRead(ferret, load, packLive, shown, pollMs);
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
