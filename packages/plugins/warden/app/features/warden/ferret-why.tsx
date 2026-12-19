/**
 * The header's "why" chip: "Stopped by you", "Stopped by the Warden: no answer after a nudge", or the live ladder step
 * ("Checking", "Nudged", "Interrupted"). Render only; `views/warden-ferret.tsx` reads and decides which one.
 */

import { WardenChipBadge } from './warden-chips.tsx';
import type { WardenChip } from './warden-vocabulary.ts';

export type FerretWhy =
  | { readonly kind: 'stopped'; readonly actor: string; readonly chip: WardenChip }
  | { readonly kind: 'step'; readonly step: string; readonly chip: WardenChip };

export function FerretWhyChip({ why }: { readonly why: FerretWhy }) {
  return (
    <span
      className="fy-warden-why inline-flex min-w-0 max-w-full items-center"
      data-warden-why={why.kind === 'stopped' ? 'stopped' : why.step}
      {...(why.kind === 'stopped' ? { 'data-stopped-by': why.actor } : {})}
    >
      <WardenChipBadge chip={why.chip} wrap />
    </span>
  );
}
