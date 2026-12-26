/** The shape of one round-3 website picture: which real piece, how a person gets it into the shown state, and how it is cropped. */
import type { Page } from 'playwright-core';

export interface Piece {
  readonly name: string;
  readonly query: string;
  readonly selector: string;
  /** The element shot, when it only exists after `prep` (then `selector` is what is waited for first). */
  readonly shot?: string;
  /** Window widths; 1280 is the label of a laptop picture. */
  readonly widths: readonly number[];
  /** The window's real width, when it differs from the label (a 1100 px board is still a laptop picture). */
  readonly viewportWidth?: number;
  readonly height?: number;
  readonly prep?: (page: Page, w: number) => Promise<void>;
  /** A crop at a block boundary, in page coordinates. Without it the element is shot whole. */
  readonly clip?: (
    page: Page,
    box: { x: number; y: number; width: number; height: number },
  ) => Promise<{ x: number; y: number; width: number; height: number }>;
  /** Selectors hidden for the shot, so a crop ends at the end of a whole block. */
  readonly hide?: readonly string[];
  /** Scene CSS for the shot (said in the hand-over). */
  readonly css?: string;
}
