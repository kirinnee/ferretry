import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import type { DiagnosticLog } from './host-diagnostics.ts';

/**
 * Where the voice host starts, asked before EACH start: Terminals makes the slice ready and names it. `undefined` means as any child (no
 * Terminals, a Mac, limits switched off, no user manager); the log says why, once for each reason. Without a fence voice still goes first
 * when memory runs out, but it has no hard edge. A refusal is thrown in Terminals' own sentence: nothing starts, and what waited is told it.
 */
export function hostPlace(
  placement: () => Pick<PlacementApi, 'voice'> | undefined,
  log: Pick<DiagnosticLog, 'info'>,
): () => Promise<string | undefined> {
  let toldOpen: string | undefined;
  return async () => {
    const place = await placement()?.voice();
    if (place === undefined) return undefined;
    if (!place.ok) throw new Error(place.error);
    if (place.value.kind === 'slice') return place.value.slice;
    if (place.value.because !== toldOpen) log.info('voice.host.unfenced', { because: place.value.because });
    toldOpen = place.value.because;
    return undefined;
  };
}
