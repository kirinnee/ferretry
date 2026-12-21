/** ONE FERRET ON THE CANVAS: two lines (name, model, state / card, PR, price) and its context as an underline. */
import type { CSSProperties } from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { toneOf } from '../../lib/pack-model.ts';
import { Cost, ModelName, PrChip, StateDot, StateWord, TaskRef } from './pack-parts.tsx';

export function NodeCard({
  member,
  root,
  style,
  onOpen,
  onTip,
  describedBy,
}: {
  readonly member: PackRow | PackSelfRow;
  readonly root: boolean;
  readonly style: CSSProperties;
  readonly onOpen: (id: string) => void;
  /** The pointer or focus is on this card (or left it: `undefined`). */
  readonly onTip: (id: string | undefined) => void;
  /** The id of the tooltip that is showing this card's last report, so a screen reader reads it with the card. */
  readonly describedBy?: string | undefined;
}) {
  const context = member.context;
  return (
    <button
      aria-describedby={describedBy}
      aria-label={`${member.name}, ${toneOf(member)}. Open its chat`}
      className="fy-pk-node"
      data-pack-node={member.id}
      data-root={root ? '' : undefined}
      data-tone={toneOf(member)}
      onBlur={() => onTip(undefined)}
      onClick={() => onOpen(member.id)}
      onFocus={() => onTip(member.id)}
      onPointerEnter={() => onTip(member.id)}
      onPointerLeave={() => onTip(undefined)}
      style={style}
      type="button"
    >
      <span className="fy-pk-l1">
        <StateDot member={member} />
        <b title={member.name}>{member.name}</b>
        <ModelName model={member.model} />
        <StateWord member={member} />
      </span>
      <span className="fy-pk-l2">
        <TaskRef member={member} />
        <PrChip member={member} none />
        <span className="fy-pk-cost">
          <Cost member={member} />
        </span>
      </span>
      {context === undefined ? null : (
        <span
          aria-hidden="true"
          className="fy-pk-ctx"
          data-basis={context.basis}
          style={{ width: `${Math.min(100, context.percent)}%` }}
          title={`context ${context.basis === 'now' ? 'now' : 'at the end'}: ${Math.round(context.percent)}%`}
        />
      )}
    </button>
  );
}
