/** The shape of one FINAL picture: which real piece, how a person gets it into the shown state, and how it is cropped. ROUND 3: `clear`. */
import type { Page } from 'playwright-core';

export interface Piece {
  readonly name: string;
  readonly query: string;
  readonly selector: string;
  /** The element shot, when it only exists after `prep` (then `selector` is what is waited for first). */
  readonly shot?: string;
  readonly widths: readonly number[];
  readonly height?: number;
  /** The browser's language for this picture (default in the kit: en-GB, which writes clock times 18:05). */
  readonly locale?: string;
  /** A narrow window on a laptop: no touch, no phone emulation, even under 600 px. */
  readonly desktop?: boolean;
  /** Shot on a TRANSPARENT ground (the page, the scrim and the sheet's own background are made clear in `prep`): the website's frame shows through. */
  readonly clear?: boolean;
  readonly prep?: (page: Page, w: number) => Promise<void>;
  /** A crop at a block boundary, in page coordinates. Without it the element is shot whole. */
  readonly clip?: (
    page: Page,
    box: { x: number; y: number; width: number; height: number },
  ) => Promise<{ x: number; y: number; width: number; height: number }>;
  /** Selectors hidden for the shot, so a crop ends at the end of a whole block. */
  readonly hide?: readonly string[];
}
