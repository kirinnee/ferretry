import type { Block } from 'durian-markdown';
import { type ReactNode, useState } from 'react';
import { heavyOf } from './heavy.ts';

const WHAT = { chart: 'points', animation: 'things' } as const;

/** A chart or an animation: drawn, or, when it is past what its text draws by itself (`heavy.ts`), a line that says how big it is and a press that draws it. */
export function DrawnUnlessHeavy({
  block,
  what,
  children,
}: {
  readonly block: Block;
  readonly what: keyof typeof WHAT;
  readonly children: ReactNode;
}) {
  const [asked, setAsked] = useState(false);
  const heavy = heavyOf(block);
  if (heavy === undefined || asked) return children;
  const { holds, steps } = heavy;
  return (
    <div className="fy-hm-heavy" data-fy-heavy={what}>
      <span>
        {`This ${what} has ${holds.toLocaleString('en-US')} ${WHAT[what]}${steps > 1 ? ` in ${String(steps)} steps` : ''} and may take a while.`}
      </span>
      <button className="btn btn-s" onClick={() => setAsked(true)} type="button">
        Draw it
      </button>
    </div>
  );
}
