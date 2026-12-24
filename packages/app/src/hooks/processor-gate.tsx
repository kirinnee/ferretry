import type { PostProcessingTarget } from '@ferretry/kernel/manifest';
import { type RefCallback, useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useOptionalShell } from '../shell/context.tsx';
import { processorsFor } from './processors.ts';

/**
 * WHAT A SURFACE ASKS BEFORE IT DRAWS A TEXT FOR A PLUGIN, in the first load: is a processor declared for this target, and has
 * the row been seen. The drawing, the asking and the parsing of an answer (`processed-text.tsx`, `post-process.ts`, `bus.ts`)
 * are not here; they come only when the answer to the first question is yes.
 */

const NEVER = () => () => undefined;
const ZERO = () => 0;

/** The processors of `daemon` that asked for `target` and whose frame is live now; none while `skip` or without a shell. */
export function useProcessors(daemon: string | undefined, target: PostProcessingTarget, skip: boolean) {
  const runtime = useOptionalShell()?.runtime;
  const hub = runtime?.loading;
  const bus = runtime?.hooks;
  const hubVersion = useSyncExternalStore(hub?.subscribe ?? NEVER, hub?.version ?? ZERO);
  const busVersion = useSyncExternalStore(bus?.subscribe ?? NEVER, bus?.version ?? ZERO);
  const processors = useMemo(() => {
    void hubVersion;
    void busVersion;
    if (skip || daemon === undefined || hub === undefined || bus === undefined) return [];
    return processorsFor(hub.plugins(daemon), target).filter(item => bus.available(daemon, item.plugin));
  }, [daemon, target, skip, hub, bus, hubVersion, busVersion]);
  return { processors, bus };
}

/** Whether any plugin of `daemon` would be asked about `target` right now: what a surface reads to know it must lay its text out for a processor. */
export function useHasProcessors(daemon: string | undefined, target: PostProcessingTarget): boolean {
  return useProcessors(daemon, target, false).processors.length > 0;
}

/**
 * `false` until the element this ref is on has been on screen once, then `true` for good: a row nobody has scrolled to is never
 * sent to a plugin, and one scrolled past keeps what it was given (no change of height behind the reader). `active` false asks
 * nothing and observes nothing. Without an `IntersectionObserver` (a test) every row counts as seen.
 */
export function useSeenOnScreen(active: boolean): readonly [RefCallback<HTMLElement>, boolean] {
  const [seen, setSeen] = useState(false);
  const watching = useRef<IntersectionObserver | undefined>(undefined);
  const ref = useCallback<RefCallback<HTMLElement>>(
    element => {
      watching.current?.disconnect();
      watching.current = undefined;
      if (element === null || !active) return;
      if (typeof IntersectionObserver === 'undefined') {
        setSeen(true);
        return;
      }
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      });
      observer.observe(element);
      watching.current = observer;
    },
    [active],
  );
  return [ref, seen];
}
