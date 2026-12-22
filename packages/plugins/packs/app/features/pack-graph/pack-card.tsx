/**
 * ONE FERRET AS A CARD ON THE TREE: one size (the canvas gives it a 256 × 100 box), four lines —
 *   1  the name (a real link to its chat), how it is doing;
 *   2  what it last said, one line;
 *   3  the model, what it cost;
 *   4  `9 turns · 3.8M tokens · 81% context`.
 * A figure that is not known is left out of the card, never "not measured": the reason stands in the details.
 * It draws only what stands ON the card. The canvas draws the box, the lines, the "+4" button on its right edge, the drag and
 * the focus, and a press on the card (not on the name) selects it: the details are `pack-details.tsx`.
 *
 * It is memoised on what it shows (`stampOf`): a read that changes one ferret draws that one card again.
 */
import { memo } from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { factsOf, stampOf } from '../../lib/card-facts.ts';
import { shortModel, toneOf } from '../../lib/pack-model.ts';
import { MemberName, StateLabel } from './helper-card.tsx';

type Member = PackRow | PackSelfRow;

export const PackCard = memo(
  function PackCard({ member, here }: { readonly member: Member; readonly here: boolean }) {
    const [turns, tokens, context, cost] = factsOf(member).facts;
    const figures = [
      turns?.missing === false ? `${turns.value} ${turns.value === '1' ? 'turn' : 'turns'}` : undefined,
      tokens?.missing === false ? `${tokens.value} tokens` : undefined,
      context?.missing === false ? `${context.value} context` : undefined,
    ].filter((part): part is string => part !== undefined);
    const said = member.last?.text;
    return (
      <div className="fy-tc" data-here={here ? '' : undefined} data-pack-card={member.id} data-tone={toneOf(member)}>
        <div className="fy-tc-l1">
          <MemberName className="fy-tc-name" member={member} />
          <StateLabel member={member} />
        </div>
        <div className="fy-tc-l2">
          {here ? <span className="fy-tc-tag">You are here</span> : null}
          {said === undefined ? null : <span className="fy-tc-said">“{said}”</span>}
        </div>
        <div className="fy-tc-l3">
          <span className="fy-tc-model" title={member.model}>
            {shortModel(member.model)}
          </span>
          {cost?.missing === false ? <b className="fy-tc-cost">{cost.value}</b> : null}
        </div>
        {figures.length === 0 ? null : (
          <div className="fy-tc-l4" data-pack-figures="">
            {figures.join(' · ')}
          </div>
        )}
      </div>
    );
  },
  (a, b) => a.here === b.here && stampOf(a.member) === stampOf(b.member),
);
