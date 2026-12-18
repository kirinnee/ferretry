/**
 * THE DURIAN WORKER, WARMED WHEN THE APP IS IDLE. Work text (an agenda tab, a task's spec) is read in the same worker as the chat
 * (r12 H11: no Durian parser on the page), so the first Work view of a visit would otherwise wait for the worker to load before
 * its first document could be read. The shell mounts this once per paired daemon (`shell.background`); it draws nothing, and after
 * the first paint, in an idle moment, it starts the worker if nothing has (`warmDurianReader`, a no-op the second time). A reader
 * who asked to save data gets no warm-up, as `prefetch-views.js` skips its prefetch for them: the worker then starts when a text
 * first needs it.
 */
import { useEffect } from 'react';
import { warmDurianReader } from './use-durian-reading.ts';

/** How long the app waits for the browser to be idle before it warms the worker anyway. */
export const WARMUP_DEADLINE_MS = 4_000;

interface Idle {
  readonly requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (handle: number) => void;
  readonly navigator?: { readonly connection?: { readonly saveData?: boolean } };
}

/** The pure part: warms at idle (or after the deadline where there is no idle callback) and returns what stops it. `undefined` when the reader asked to save data. */
export function warmAtIdle(scope: Idle, warm: () => void): (() => void) | undefined {
  if (scope.navigator?.connection?.saveData === true) return undefined;
  if (scope.requestIdleCallback !== undefined) {
    const handle = scope.requestIdleCallback(warm, { timeout: WARMUP_DEADLINE_MS });
    return () => scope.cancelIdleCallback?.(handle);
  }
  const timer = setTimeout(warm, WARMUP_DEADLINE_MS);
  return () => clearTimeout(timer);
}

export function DurianWarmupHost(): null {
  useEffect(() => warmAtIdle(globalThis as unknown as Idle, warmDurianReader), []);
  return null;
}
