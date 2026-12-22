/**
 * The Ferretry logomark, inline: the ferret's head.
 *
 * It is the same head as the mascot (`ferret/marks.tsx`), redrawn for the room it gets: `size` picks the 64, 32 or 16 px
 * drawing, so the mark stays a ferret from a header down to a tab. `mono` is the one-colour variant, a silhouette with the
 * face cut out that paints with `currentColor`, for chrome that must take the colour of its text (a quiet header, a tinted
 * lockup, a printout). The icon files in `public/icons` are rendered from these same drawings by
 * `scripts/local/gen-brand.ts`.
 *
 * INLINE SVG RATHER THAN AN <img>: no second round trip for a few hundred bytes, no flash of a missing mark in a header
 * the reader sees first, and the one-colour variant can only inherit `currentColor` when it is inline.
 *
 * DECORATIVE BY DEFAULT. Every place this renders sits beside the word Ferretry as a lockup, so the mark is `aria-hidden`
 * and the text carries the name.
 */
import { cn } from './lib/class-names.ts';
import { HeadMark, markSizeFor, MonoMark } from './ferret/marks.tsx';

export interface BrandMarkProps {
  /** Rendered edge length in px. 20 matches the icon size of the header lockups. */
  readonly size?: number;
  /** One colour: the head as a silhouette that paints with `currentColor`. */
  readonly mono?: boolean;
  readonly className?: string;
}

export function BrandMark({ size = 20, mono = false, className = '' }: BrandMarkProps) {
  const drawing = mono ? 64 : markSizeFor(size);
  return (
    <svg
      viewBox={`0 0 ${drawing} ${drawing}`}
      width={size}
      height={size}
      aria-hidden="true"
      // Keeps the mark out of the tab order in the browsers that still put SVG
      // in it, which no `aria-hidden` alone prevents.
      focusable="false"
      className={cn('shrink-0', className)}
    >
      {mono ? <MonoMark /> : <HeadMark size={drawing as 16 | 32 | 64} />}
    </svg>
  );
}
