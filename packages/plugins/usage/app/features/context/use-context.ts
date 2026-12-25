import { useCallback, useEffect, useRef, useState } from 'react';
import { useDocumentVisible } from '@ferretry/app/ui';
import { isGrantRefusal } from '@ferretry/kernel/manifest';
import type { ContextAnalysis, ContextScope } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';
import { listenFor, PacedLoop, readFailed, readOk } from '../live/paced-loop.ts';
import { fetchContext } from './context-api.ts';

export type ContextRead =
  | { readonly kind: 'loading'; readonly previous: ContextAnalysis | undefined }
  /**
   * `unchanged`: the daemon said this is the answer already held (the same object), and `readAt` is when THIS page last heard it, on its
   * own clock: the page says "up to date" from that, since the answer's own `computedAt` is old after a 304.
   */
  /**
   * `since`, set only when a later read FAILED and this is the last good answer of the same ferret and scope: when it was heard
   * (the page's clock). The next good read, whole or unchanged, clears it.
   */
  | {
      readonly kind: 'ready';
      readonly analysis: ContextAnalysis;
      readonly unchanged: boolean;
      readonly readAt: number;
      readonly since?: number;
    }
  | { readonly kind: 'refused'; readonly why: string; readonly busy: boolean };

/** Why a read failed, in a sentence a person can act on. */
export function refusalSentence(error: unknown): { why: string; busy: boolean } {
  const refusal = callRefusal(error);
  if (refusal?.code === 'context_busy') return { why: refusal.message, busy: true };
  if (refusal !== undefined) return { why: refusal.message, busy: false };
  return {
    why: error instanceof Error ? `The daemon's answer could not be read: ${error.message}` : 'The read failed.',
    busy: false,
  };
}

/**
 * The analysis of one ferret and scope. It reads when the ferret or scope changes and on `reload` (`fresh` reads the
 * transcripts again instead of the daemon's cache). While a read is under way the last answer stays on screen.
 */
export function useContextAnalysis(client: UsageClient, ferret: string, scope: ContextScope, shown = true) {
  const [read, setRead] = useState<ContextRead>({ kind: 'loading', previous: undefined });
  const latest = useRef<
    | { readonly key: string; readonly analysis: ContextAnalysis; readonly unchanged: boolean; readonly readAt: number }
    | undefined
  >(undefined);
  const [round, setRound] = useState({ n: 0, fresh: false });
  const freshRound = useRef(0);
  // The round whose first read was made: a round the person started (Try again, Recompute) is read whole, once; polls are tagged.
  const pressedRound = useRef(0);
  const visible = useDocumentVisible() && shown;
  useEffect(() => {
    if (!visible || ferret === '') return;
    // The last answer stays up while the SAME question is read again; another ferret or scope shows no stale numbers.
    const key = `${ferret}:${scope}`;
    setRead({ kind: 'loading', previous: latest.current?.key === key ? latest.current.analysis : undefined });
    // One loop reads for this page: the daemon's "something moved" event asks for the next read (one at a time, at most one per
    // 2.5 s, 5 s once two in a row found nothing new) brings the next read forward; the timer keeps today's 5 s, feed or no feed.
    const loop = new PacedLoop({
      // An event read that found nothing new may have come before the daemon re-read the file: one more read (a 304), a gap later.
      confirmUnchanged: true,
      // Events only make the page FASTER: the timer keeps today's 5 s (a held read that finds nothing new is a 304, 3 to 23 ms).
      fallbackMs: () => 5_000,
      read: async signal => {
        const fresh = round.fresh && freshRound.current !== round.n;
        if (fresh) freshRound.current = round.n;
        const press = round.n !== pressedRound.current;
        pressedRound.current = round.n;
        try {
          const { value: analysis, unchanged } = await fetchContext(client, ferret, scope, { fresh, press }, signal);
          if (signal.aborted) return readOk(false, false);
          const readAt = Date.now();
          latest.current = { key, analysis, unchanged, readAt };
          // An unchanged answer is the SAME object: its sections are not drawn again, so an open one, the scroll and the focus stay.
          setRead({ kind: 'ready', analysis, unchanged, readAt });
          // A PARTIAL answer (the daemon cut its work short) is read on after 5 s, like a failure.
          return readOk(!unchanged, analysis.partial !== null);
        } catch (error: unknown) {
          if (signal.aborted) return readOk(false, false);
          const refusal = refusalSentence(error);
          const page = latest.current?.key === key ? latest.current : undefined;
          // A right taken away (the grant) means these numbers may not stay on screen. Anything else keeps them, an unlock that ran out
          // included (a locked device keeps what it held, read-only): the page says since when.
          if (isGrantRefusal(error)) latest.current = undefined;
          else if (page !== undefined) {
            // A busy daemon is asked again and the page stays up, unmarked: a moment, not a fault. Any other failure keeps the page
            // and says since when it is old.
            const { unchanged, readAt } = page;
            setRead({
              kind: 'ready',
              analysis: page.analysis,
              unchanged,
              readAt,
              ...(refusal.busy ? {} : { since: readAt }),
            });
            return readFailed;
          }
          setRead({ kind: 'refused', ...refusal });
          return readFailed;
        }
      },
    });
    loop.start();
    const stop = listenFor(client, loop);
    return () => {
      stop();
      loop.stop();
    };
  }, [client, ferret, scope, round, visible]);
  const reload = useCallback((fresh: boolean) => setRound(previous => ({ n: previous.n + 1, fresh })), []);
  return { read, reload };
}

/** CSS-hidden tabs and collapsed side panes stay mounted; observe the whole panel, not a scrollable child. */
export function useContextPanelVisible(ferret: string) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (ferret === '' || ref.current === null) return;
    const ancestors: HTMLElement[] = [];
    for (let node: HTMLElement | null = ref.current; node !== null; node = node.parentElement) ancestors.push(node);
    const check = (): void =>
      setShown(
        ancestors.every(node => {
          const style = getComputedStyle(node);
          return !node.hidden && style.display !== 'none' && style.visibility !== 'hidden';
        }),
      );
    check();
    const observer = new MutationObserver(check);
    // Tab selection and side-pane collapse change attributes above this still-mounted panel.
    for (const node of ancestors) observer.observe(node, { attributes: true });
    window.addEventListener('resize', check);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [ferret]);
  return { ref, shown };
}
