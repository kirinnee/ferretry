/**
 * ONE FERRET AS A CARD ON THE TREE: one size (the canvas gives it a 256 × 100 box), four lines —
 *   1  the name (a real link to its chat), how it is doing;
 *   2  what it last said, one line;
 *   3  the model, what it cost;
 *   4  `9 turns · 3.8M tokens · 81% context`.
 * The card is a plain box with TWO real controls side by side: the name, a link to the chat, and "Details of <name>", a button whose
 * press area covers the rest of the card. There is no link inside a button and no click handler on the box itself.
 * A figure that is not known is left out of the card, never "not measured": the reason stands in the details.
 * It draws only what stands ON the card. The canvas draws the box, the lines, the "+4" button under its lower edge, the drag and
 * the focus, and a press on the card (not on the name) selects it: the details are `pack-details.tsx`.
 *
 * It is memoised on what it shows (`stampOf`): a read that changes one ferret draws that one card again.
 */
import { memo } from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { factsOf, stampOf } from '../../lib/card-facts.ts';
import { shortModel, toneOf } from '../../lib/pack-model.ts';
import { MemberName, StateLabel, useActions } from './helper-card.tsx';

type Member = PackRow | PackSelfRow;

/** The chip a ferret with many helpers ends with: its waiting ones folded, "+6 waiting". The whole node is the control. */
export function PackMore({
  count,
  word,
  open,
}: {
  readonly count: number;
  readonly word: string;
  readonly open: boolean;
}) {
  return (
    <div className="fy-tx-chip fy-tx-more" title={`${open ? 'Fold' : 'Show'} ${count} ${word}`}>
      <b>
        {open ? 'Fold' : '+'}
        {open ? ' ' : ''}
        {count} {word}
      </b>
    </div>
  );
}

/** A ferret ABOVE "You are here": a small chip, a dot, its name (a link), no figures. */
export const PackChip = memo(
  function PackChip({ member }: { readonly member: Member }) {
    return (
      <div className="fy-tx-chip" data-pack-card={member.id} data-tone={toneOf(member)}>
        <i aria-hidden="true" className="fy-pg-dot" data-tone={toneOf(member)} />
        <MemberName className="fy-tx-name" member={member} />
      </div>
    );
  },
  (a, b) => stampOf(a.member) === stampOf(b.member),
);

/** "3.77M" -> "3.8M", "81%" stays: the short words of a narrow card's last line. */
const roundFigure = (value: string): string => {
  const match = /^(\d+(?:\.\d+)?)([kMG]?)$/.exec(value);
  return match === null ? value : `${Math.round(Number(match[1]) * 10) / 10}${match[2]}`;
};

export const PackCard = memo(
  function PackCard({
    member,
    here,
    narrow,
  }: {
    readonly member: Member;
    readonly here: boolean;
    /** Drawn under 240 px (a child stepped in below level 1): the last line says "9 turns · 3.8M · 81%". */
    readonly narrow: boolean;
  }) {
    const [turns, tokens, context, cost] = factsOf(member).facts;
    const figures = [
      turns?.missing === false ? `${turns.value} ${turns.value === '1' ? 'turn' : 'turns'}` : undefined,
      tokens?.missing === false ? `${tokens.value} tokens` : undefined,
      context?.missing === false ? `${context.value} context` : undefined,
    ].filter((part): part is string => part !== undefined);
    const short = [
      turns?.missing === false ? `${turns.value} ${turns.value === '1' ? 'turn' : 'turns'}` : undefined,
      tokens?.missing === false ? roundFigure(tokens.value) : undefined,
      context?.missing === false ? context.value : undefined,
    ].filter((part): part is string => part !== undefined);
    const said = member.last?.text;
    const actions = useActions();
    return (
      <div className="fy-tc" data-here={here ? '' : undefined} data-pack-card={member.id} data-tone={toneOf(member)}>
        <button
          aria-label={`Details of ${member.name}`}
          className="fy-tc-details"
          data-pack-details-of={member.id}
          onClick={() => actions.select(member.id)}
          type="button"
        />
        <div className="fy-tc-l1">
          <MemberName className="fy-tc-name" member={member} />
          <StateLabel member={member} />
        </div>
        {here ? <span className="fy-tc-tag">You are here</span> : null}
        {said === undefined ? null : (
          <div className="fy-tc-l2">
            <span className="fy-tc-said">“{said}”</span>
          </div>
        )}
        <div className="fy-tc-l3">
          <span className="fy-tc-model" title={member.model}>
            {shortModel(member.model)}
          </span>
          {cost?.missing === false ? <b className="fy-tc-cost">{cost.value}</b> : null}
        </div>
        {figures.length === 0 ? null : (
          <div className="fy-tc-l4" data-pack-figures="">
            {narrow ? (
              <>
                <span aria-hidden="true">{short.join(' · ')}</span>
                <span className="fy-tc-sr">{figures.join(' · ')}</span>
              </>
            ) : (
              figures.join(' · ')
            )}
          </div>
        )}
      </div>
    );
  },
  (a, b) => a.here === b.here && a.narrow === b.narrow && stampOf(a.member) === stampOf(b.member),
);
