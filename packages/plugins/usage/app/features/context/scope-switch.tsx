import { SelectBox } from '@ferretry/app/ui';
import type { ContextMember } from '../../../contract/index.ts';

/** Up to this many OTHER ferrets in a pack each get a chip; past it they go behind a searchable picker (a pack can hold 300+). */
export const CHIPS_UP_TO = 5;

/**
 * The scope: the whole pack, this ferret alone, or another ferret of the pack. A small pack shows a chip for each ferret; a large one shows `Pack` and `This ferret` and one searchable list for all the others
 * (the app's own select box: a popover on a desktop, a centred dialog with search on a phone).
 */
export function ScopeSwitch({
  members,
  subject,
  selected,
  onChoose,
}: {
  readonly members: readonly ContextMember[];
  /** The ferret this page is of: the root of the pack. */
  readonly subject: string;
  /** `undefined` is the whole pack. */
  readonly selected: string | undefined;
  readonly onChoose: (ferret: string | undefined) => void;
}) {
  if (members.length < 2) return null;
  const others = members.filter(member => member.id !== subject);
  const chips = others.length <= CHIPS_UP_TO;
  const otherSelected = selected !== undefined && selected !== subject;
  return (
    <div className="ctx-scope" role="toolbar" aria-label="Scope" data-context-scope="">
      <button type="button" aria-pressed={selected === undefined} onClick={() => onChoose(undefined)}>
        Pack
      </button>
      <button type="button" aria-pressed={selected === subject} onClick={() => onChoose(subject)}>
        This ferret
      </button>
      {chips ? (
        others.map(member => (
          <button
            key={member.id}
            type="button"
            aria-pressed={selected === member.id}
            title={member.note ?? member.name}
            onClick={() => onChoose(member.id)}
          >
            {member.name}
          </button>
        ))
      ) : (
        <div className="ctx-pick" data-context-pick="" data-chosen={otherSelected ? '' : undefined}>
          <SelectBox
            label="Another ferret"
            className="ctx-pick-box"
            placeholder={`Another ferret (${String(others.length)})`}
            value={otherSelected ? selected : ''}
            onChange={next => onChoose(next === '' ? undefined : next)}
            searchable="always"
            options={others.map(member => ({
              value: member.id,
              label: member.name,
              hint: `${member.harness} · ${String(member.turns)} turns${member.note === undefined ? '' : ` · ${member.note}`}`,
            }))}
          />
        </div>
      )}
    </div>
  );
}
