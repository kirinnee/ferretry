/**
 * THE FERRET OF AN EMPTY PAGE: one small, calm picture above the short line a screen says when it has nothing else to show
 * ("No ferrets are running.", "All done."). The words stay the message; this is `aria-hidden` company for them.
 *
 *   <EmptyFerret pose="sleep" />
 *
 * THE RULES OF THE PLACE. Only where one short line stands in real empty space, never in a dense work screen. The box is
 * fixed (112 px tall) from the first paint, whether or not the drawing has arrived, so the line below it never moves when
 * it does (`empty-ferret.css` sizes it: 112 px in a card and the side list, 144 px, 160 from 1024 px wide, on a page that
 * is empty; `sleep` and `peek` are cropped to the drawing, which sits low in the box). The drawing is the app's lazy `Ferret` (`ferret/app-ferret.ts`): until it is there the box is empty, and if it can
 * never load the box stays empty and the words stand alone. It only
 * blinks and breathes: the poses' own moves are off (`empty-ferret.css`).
 *
 * NEVER TWO ON ONE SCREEN. Every mounted `EmptyFerret` is a claim; only one wins and the others draw nothing. A place in
 * the page's main area outranks one in a side column (`aside`); among equals the newest wins. A side column that loses keeps its
 * empty box, so its line does not move when a page beside it turns empty or is left.
 *
 * NO ROOM, NO FERRET: under 200 px of free width (a column that sets `fy-room`) or on a viewport under 420 px tall the box
 * is not drawn (`empty-ferret.css`).
 */
import { useLayoutEffect, useRef, useState } from 'react';
import './empty-ferret.css';
import { Ferret } from './ferret/app-ferret.ts';
import type { PoseName } from './ferret/poses.ts';

/** The height the drawing is told it has (under 200, so no paper grain): the box itself is sized by `empty-ferret.css`. */
const DRAWN_AT = 144;

interface Claim {
  readonly aside: boolean;
}

const claims: Claim[] = [];
const listeners = new Set<() => void>();
const winner = (): Claim | undefined => claims.findLast(claim => !claim.aside) ?? claims.at(-1);
const changed = (): void => {
  for (const listener of listeners) listener();
};

export interface EmptyFerretProps {
  readonly pose: PoseName;
  /** The place is a side column beside the page's main area: any other empty ferret on the screen wins over this one. */
  readonly aside?: boolean;
  /** `page`: the whole page area is empty (bigger, 32 px of air above). `card`, the default: a panel or card (112 px, 24 px). */
  readonly kind?: 'page' | 'card';
  /** Left-aligned with the words beside it, not centred (a card whose text is left-aligned). */
  readonly start?: boolean;
}

export function EmptyFerret({ pose, aside = false, kind = 'card', start = false }: EmptyFerretProps) {
  const claim = useRef<Claim>({ aside });
  const [wins, setWins] = useState(false);
  // State set in a layout effect is drawn before the browser paints. A store hook would hear of the claim only after the paint,
  // and the line below would be seen without the box, then jump.
  useLayoutEffect(() => {
    const mine = claim.current;
    const listen = (): void => setWins(winner() === mine);
    listeners.add(listen);
    claims.push(mine);
    changed();
    return () => {
      listeners.delete(listen);
      claims.splice(claims.indexOf(mine), 1);
      changed();
    };
  }, []);
  if (!wins && !aside) return null;
  return (
    <div
      aria-hidden="true"
      className="fy-empty-ferret"
      data-empty-ferret={pose}
      data-kind={aside ? 'aside' : kind}
      data-start={start ? '' : undefined}
    >
      {wins ? <Ferret follow={false} pose={pose} size={DRAWN_AT} /> : null}
    </div>
  );
}
