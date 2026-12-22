/** ONE FERRET ON THE CANVAS, inside the canvas's 240 × 84 box: its name and state, what it last said, its model, context and price. */
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { figuresOf, toneOf } from '../../lib/pack-model.ts';
import { Cost, ModelName, StateDot, StateWord } from './pack-parts.tsx';

export function NodeCard({
  member,
  here,
  chip = false,
}: {
  readonly member: PackRow | PackSelfRow;
  /** This is the ferret the pack was opened for: the card says "You are here". */
  readonly here: boolean;
  /** A ferret above "you are here": a dot and a name. */
  readonly chip?: boolean;
}) {
  if (chip)
    return (
      <div className="fy-pk-chip" data-tone={toneOf(member)}>
        <StateDot member={member} />
        <b title={member.name}>{member.name}</b>
      </div>
    );
  const context = member.context;
  const figures = figuresOf(member);
  return (
    <div className="fy-pk-node" data-here={here ? '' : undefined} data-tone={toneOf(member)}>
      <span className="fy-pk-l1">
        <StateDot member={member} />
        <b title={member.name}>{member.name}</b>
        <StateWord member={member} />
      </span>
      <span className="fy-pk-l2">{member.last?.text ?? 'Nothing reported yet'}</span>
      <span className="fy-pk-l3" data-pack-figures="" title={figures.why}>
        <ModelName model={member.model} />
        <span>{figures.context}</span>
        <span className="fy-pk-cost">
          <Cost member={member} />
        </span>
      </span>
      {here ? (
        <span aria-hidden="true" className="fy-pk-here" data-pack-here="">
          You are here
        </span>
      ) : null}
      {context === undefined ? null : (
        <span
          aria-hidden="true"
          className="fy-pk-ctx"
          data-basis={context.basis}
          style={{ width: `${Math.min(100, context.percent)}%` }}
        />
      )}
    </div>
  );
}
