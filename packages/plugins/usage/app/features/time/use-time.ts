import { useDocumentVisible } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TimeAnalysis } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';
import { fetchTime, type TimeWindowQuery } from './time-api.ts';

export type TimeRead =
  | { readonly kind: 'loading'; readonly previous: TimeAnalysis | undefined }
  /** `since` is when this page was last read, set only when a later read failed and this page is the last good one. */
  | { readonly kind: 'ready'; readonly analysis: TimeAnalysis; readonly since?: number }
  | { readonly kind: 'refused'; readonly why: string; readonly busy: boolean };

/** Why a read failed, in a sentence a person can act on. A daemon that is busy says so and is asked again. */
export function timeRefusal(error: unknown): { why: string; busy: boolean } {
  const refusal = callRefusal(error);
  // A daemon that is busy says so in one sentence of ours, whatever words it used: the page asks again by itself.
  if (refusal !== undefined && refusal.code.endsWith('_busy'))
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
/** A window the person is still moving is not asked for until it has been still this long. */
const WINDOW_SETTLE_MS = 350;

/**
 * The whole timeline of one ferret. It reads when the ferret changes, when it is shown and on `reload`, and again while it is
 * shown. While a read is under way the last answer stays on screen, and one that fails once keeps the page it had.
 */
export function useTimeAnalysis(
  client: UsageClient,
  ferret: string,
  shown: boolean,
  pollMs: number | undefined = undefined,
) {
  const [read, setRead] = useState<TimeRead>({ kind: 'loading', previous: undefined });
  const latest = useRef<
    { readonly ferret: string; readonly analysis: TimeAnalysis; readonly readAt: number } | undefined
  >(undefined);
  const [round, setRound] = useState(0);
  // Which round the last read was made for: "Try again" starts a new one, and the effect below is re-run by it.
  const readRound = useRef(0);
  const visible = useDocumentVisible() && shown;
  useEffect(() => {
    if (!visible || ferret === '') return;
    readRound.current = round;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setRead({ kind: 'loading', previous: latest.current?.ferret === ferret ? latest.current.analysis : undefined });
    const load = (): void => {
      let next = pollMs ?? LIVE_POLL_MS;
      fetchTime(client, ferret, undefined, controller.signal)
        .then(
          analysis => {
            if (controller.signal.aborted) return;
            latest.current = { ferret, analysis, readAt: Date.now() };
            next = pollMs ?? (analysis.live ? LIVE_POLL_MS : IDLE_POLL_MS);
            setRead({ kind: 'ready', analysis });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            const refusal = timeRefusal(error);
            const page = latest.current?.ferret === ferret ? latest.current : undefined;
            // A busy daemon is asked again; the page it had stays up meanwhile, unmarked: it is a moment, not a fault.
            if (refusal.busy && page !== undefined) return;
            // One failed read keeps the last good page and says since when it is old. The error page is for a ferret never read.
            if (page !== undefined) setRead({ kind: 'ready', analysis: page.analysis, since: page.readAt });
            else setRead({ kind: 'refused', ...refusal });
          },
        )
        .finally(() => {
          if (!controller.signal.aborted) timer = setTimeout(load, next);
        });
    };
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, ferret, round, visible, pollMs]);
  const reload = useCallback(() => setRound(previous => previous + 1), []);
  return { read, reload };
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
