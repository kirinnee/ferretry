import { useDocumentVisible } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SystemView } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';
import { fetchSystem } from './system-api.ts';

export type SystemRead =
  | { readonly kind: 'loading' }
  /** `since` is when this page was last read, set only when a later read failed and this page is the last good one. */
  | { readonly kind: 'ready'; readonly view: SystemView; readonly since?: number }
  | { readonly kind: 'refused'; readonly why: string; readonly tooOld: boolean };

/** How often the page asks while it is on screen. A hidden page asks not at all. */
export const SYSTEM_POLL_MS = 10_000;

function refusal(error: unknown): { why: string; tooOld: boolean } {
  const known = callRefusal(error);
  // A daemon from before this page answers "no such route".
  if (known?.status === 404)
    return { why: 'This daemon is too old to show System. Update it, then open this page again.', tooOld: true };
  if (known?.status === 403) return { why: 'This device may not read the machine’s numbers.', tooOld: false };
  return {
    why: error instanceof Error ? `The daemon’s answer could not be read: ${error.message}` : 'The read failed.',
    tooOld: false,
  };
}

/** The system answer, asked again every 10 seconds while the page is visible. One failed read keeps the last good page and says since when. */
export function useSystem(client: UsageClient, pollMs: number = SYSTEM_POLL_MS) {
  const [read, setRead] = useState<SystemRead>({ kind: 'loading' });
  const [round, setRound] = useState(0);
  const last = useRef<{ view: SystemView; at: number } | undefined>(undefined);
  const visible = useDocumentVisible();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` is only a reason to read again ("Try again").
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = (): void => {
      fetchSystem(client, controller.signal)
        .then(
          view => {
            if (controller.signal.aborted) return;
            last.current = { view, at: Date.now() };
            setRead({ kind: 'ready', view });
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            const kept = last.current;
            if (kept !== undefined) setRead({ kind: 'ready', view: kept.view, since: kept.at });
            else setRead({ kind: 'refused', ...refusal(error) });
          },
        )
        .finally(() => {
          if (!controller.signal.aborted) timer = setTimeout(run, pollMs);
        });
    };
    run();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [client, pollMs, round, visible]);
  const reload = useCallback(() => setRound(previous => previous + 1), []);
  return { read, reload };
}
