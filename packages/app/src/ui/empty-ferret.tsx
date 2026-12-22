/**
 * THE FERRET OF AN EMPTY PAGE: one small, calm picture above the short line a screen says when it has nothing else to show
 * ("No ferrets are running.", "All done."). The words stay the message; this is `aria-hidden` company for them.
 *
 *   <EmptyFerret pose="sleep" />
 *
 * THE RULES OF THE PLACE. Only where one short line stands in real empty space, never in a dense work screen. The box is
 * fixed (112 px tall) from the first paint, whether or not the drawing has arrived, so the line below it never moves when
 * it does. The drawing is the app's lazy `Ferret` (`ferret/app-ferret.ts`): until it is there the box is empty, and if it can
 * never load (a page that failed to load is one of these places) the box stays empty and the words stand alone. It only
 * blinks and breathes: the poses' own moves are off (`empty-ferret.css`).
 *
 * NEVER TWO ON ONE SCREEN. Every mounted `EmptyFerret` is a claim; only one wins and the others draw nothing, not even a box.
 * A place in the page's main area outranks one in a side column (`aside`); among equals the newest wins.
 *
 * NO ROOM, NO FERRET: under 200 px of free width (a column that sets `fy-room`) or on a viewport under 420 px tall the box
 * is not drawn (`empty-ferret.css`).
 */
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import './empty-ferret.css';
import { sizeStyle } from './ferret/box.ts';
import { Ferret } from './ferret/app-ferret.ts';
import type { PoseName } from './ferret/poses.ts';

/** The box's height in px: inside the 96 to 128 px the places are designed for. */
const HEIGHT = 112;

interface Claim {
  readonly aside: boolean;
}

const claims: Claim[] = [];
const listeners = new Set<() => void>();
const winner = (): Claim | undefined => claims.findLast(claim => !claim.aside) ?? claims.at(-1);
const changed = (): void => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export interface EmptyFerretProps {
  readonly pose: PoseName;
  /** The place is a side column beside the page's main area: any other empty ferret on the screen wins over this one. */
  readonly aside?: boolean;
}

export function EmptyFerret({ pose, aside = false }: EmptyFerretProps) {
  const claim = useRef<Claim>({ aside });
  const wins = useSyncExternalStore(subscribe, () => winner() === claim.current);
  useLayoutEffect(() => {
    const mine = claim.current;
    claims.push(mine);
    changed();
    return () => {
      claims.splice(claims.indexOf(mine), 1);
      changed();
    };
  }, []);
  if (!wins) return null;
  return (
    <div aria-hidden="true" className="fy-empty-ferret" data-empty-ferret={pose} style={sizeStyle(HEIGHT)}>
      <Ferret follow={false} pose={pose} size={HEIGHT} />
    </div>
  );
}
