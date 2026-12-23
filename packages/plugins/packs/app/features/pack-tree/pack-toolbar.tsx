/**
 * THE PACK'S SMALL CONTROLS: the one that hides or shows the ended ferrets, the one that opens or folds every branch, and the Graph | List switch. Both are compact (28 px,
 * never under 24 px in any style, `pack-tree.css`) because the summary is one line of facts and its controls must not make it two.
 * A control says what a tap DOES ("Show 300 ended", "Hide ended"), never the state it is in.
 */
import type { ViewMode } from '../../lib/pack-model.ts';

/** "Hide ended" while they are shown; "Show 300 ended" while they are hidden. */
export function HideEndedButton({
  hidden,
  count,
  onToggle,
}: {
  readonly hidden: boolean;
  readonly count: number;
  readonly onToggle: () => void;
}) {
  return (
    <button className="fy-pk-tool" data-pack-hide-ended="" onClick={onToggle} type="button">
      {hidden ? `Show ${count} ended` : 'Hide ended'}
    </button>
  );
}

const OPTIONS: readonly { readonly value: ViewMode; readonly label: string }[] = [
  { value: 'graph', label: 'Graph' },
  { value: 'list', label: 'List' },
];

/** "Open all" while some branch is folded, "Fold all" once every one is open: the look over the whole family. */
export function OpenAllButton({ allOpen, onToggle }: { readonly allOpen: boolean; readonly onToggle: () => void }) {
  return (
    <button className="fy-pk-tool" data-pack-open-all="" onClick={onToggle} type="button">
      {allOpen ? 'Fold all' : 'Open all'}
    </button>
  );
}

/** Graph | List: one pill of two, the chosen one pressed. */
export function ViewSwitch({
  value,
  onChange,
}: {
  readonly value: ViewMode;
  readonly onChange: (mode: ViewMode) => void;
}) {
  return (
    <fieldset aria-label="Pack view" className="fy-pk-switch" data-pack-switch="">
      {OPTIONS.map(option => (
        <button
          aria-pressed={option.value === value}
          className="fy-pk-tool"
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}
