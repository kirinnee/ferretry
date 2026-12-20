import type { ContextMember } from '../../../contract/index.ts';
import { swatchOf } from './growth-chart.tsx';

/** The scope: the whole pack, or one ferret of it. A chip per ferret, in the colour its curve is drawn in. */
export function ScopeSwitch({
  members,
  selected,
  onChoose,
}: {
  readonly members: readonly ContextMember[];
  /** `undefined` is the whole pack. */
  readonly selected: string | undefined;
  readonly onChoose: (ferret: string | undefined) => void;
}) {
  if (members.length < 2) return null;
  return (
    <div className="ctx-scope" role="toolbar" aria-label="Scope" data-context-scope="">
      <button type="button" aria-pressed={selected === undefined} onClick={() => onChoose(undefined)}>
        Pack
      </button>
      {members.map((member, index) => (
        <button
          key={member.id}
          type="button"
          aria-pressed={selected === member.id}
          title={member.note ?? member.name}
          onClick={() => onChoose(member.id)}
        >
          <i className="ctx-sw" style={{ background: swatchOf(index) }} />
          {member.name}
        </button>
      ))}
    </div>
  );
}
