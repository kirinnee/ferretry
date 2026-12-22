/**
 * HOW ONE HELPER IS DOING, as a dot and a word (and the reason when it needs you or has ended). The "Started helper" card in
 * the lead's chat draws it (`pack-call.tsx`); the Pack page's List has its own rows (`features/pack-tree/phone-list.tsx`).
 * Both read the state through `lib/helper-state.ts`, so they never disagree about the same ferret.
 */

import type { HelperReading } from '../lib/helper-state.ts';

/** A small dot and a word for how a helper is doing, and why when there is a reason. */
export function HelperStateLabel({ reading }: { readonly reading: HelperReading }) {
  return (
    <span className="fy-helper-state" data-helper-state={reading.state}>
      <span aria-hidden="true" className="fy-helper-dot" />
      <span>{reading.word}</span>
      {reading.reason === undefined ? null : <span className="fy-helper-reason"> — {reading.reason}</span>}
    </span>
  );
}
