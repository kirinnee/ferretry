/**
 * The header's "why", as the ferret's status TEXT: "Stopped by you", "Stopped by the Warden: no answer after a nudge", or the
 * live ladder step ("Checking", "Nudged", "Interrupted"). Render only; `views/warden-ferret.tsx` reads and decides which one.
 *
 * It is a second line of the status, not a chip: no Badge, no tone colour, the same size and colour as the word Ferrets draws
 * beside it (`.fy-ferret-status`: muted, `--text-sm`). A step that is working carries the same small spinner the status
 * mark uses, never a pill.
 */

import { Spinner } from '@ferretry/app/ui';
import type { WardenChip } from './warden-vocabulary.ts';

export type FerretWhy =
  | { readonly kind: 'stopped'; readonly actor: string; readonly chip: WardenChip }
  | { readonly kind: 'step'; readonly step: string; readonly chip: WardenChip };

export function FerretWhyChip({ why }: { readonly why: FerretWhy }) {
  return (
    <span
      className="fy-warden-why inline-flex min-w-0 max-w-full items-center gap-[6px] break-words text-[length:var(--text-sm)] text-muted"
      data-warden-why={why.kind === 'stopped' ? 'stopped' : why.step}
      {...(why.kind === 'stopped' ? { 'data-stopped-by': why.actor } : {})}
    >
      {why.chip.busy === true && <Spinner size={11} wait />}
      <span data-warden-why-text="">{why.chip.label}</span>
    </span>
  );
}
