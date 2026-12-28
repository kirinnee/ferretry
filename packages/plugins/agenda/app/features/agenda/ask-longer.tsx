/**
 * "ALLOW FOR LONGER": options that share a group (`group` and `pick` on an ask's option, `AskOptionSchema` in Asks) fold behind ONE button of the
 * group's name. Pressed, it opens in place: a row of first words (for whom), a row of second words (how long), and ONE button that carries the
 * option's whole label. No earlier press counts. What is answered is that option's own label, so nothing that checks an answer changes.
 * The component of its own, so a page that turns the item around keeps it whole: it asks nothing of the page but a way to press a label.
 */

import { useState } from 'react';
import { Button } from '../../shell.ts';
import type { AskChoice } from './ask-need.tsx';
import './ask-longer.css';

/** One option of a group: the sentence that is answered, and the two short words it is picked by. */
export interface LongerOption {
  readonly label: string;
  readonly pick: readonly [string, string];
}

/** The words of a column in the order they first stand. */
const wordsAt = (options: readonly LongerOption[], at: 0 | 1): readonly string[] => [
  ...new Set(options.map(option => option.pick[at])),
];

export interface LongerProps {
  readonly name: string;
  readonly options: readonly LongerOption[];
  readonly disabled?: boolean;
  readonly busy?: boolean;
  /** The whole label of the option that was chosen and confirmed with the one button. */
  readonly onPick: (label: string) => void;
}

export function LongerGroup({ name, options, disabled = false, busy = false, onPick }: LongerProps) {
  const [open, setOpen] = useState(false);
  const [first, setFirst] = useState<string | undefined>(undefined);
  const [second, setSecond] = useState<string | undefined>(undefined);
  // A pair that no option has stands for nothing: the one button is there only when both words name a real option.
  const chosen = options.find(option => option.pick[0] === first && option.pick[1] === second);
  return (
    <div className="fy-ask-longer" data-ask-longer="" data-open={open ? '' : undefined}>
      <Button
        aria-expanded={open}
        className="fy-ask-choice"
        data-answer={`group:${name}`}
        disabled={disabled}
        onClick={() => setOpen(was => !was)}
        type="button"
        variant="secondary"
      >
        <span className="fy-ask-choice__words">
          <span className="fy-ask-choice__top">
            <span className="fy-ask-choice__label">{name}</span>
          </span>
        </span>
      </Button>
      {!open ? null : (
        <div className="fy-ask-longer__steps">
          {([0, 1] as const).map(at => {
            const picked = at === 0 ? first : second;
            return (
              <fieldset aria-label={at === 0 ? 'For whom' : 'For how long'} className="fy-ask-longer__row" key={at}>
                {wordsAt(options, at).map(word => (
                  <Button
                    aria-pressed={picked === word}
                    className="fy-ask-longer__word"
                    disabled={disabled}
                    key={word}
                    onClick={() => (at === 0 ? setFirst(word) : setSecond(word))}
                    type="button"
                    variant={picked === word ? 'primary' : 'outline'}
                  >
                    {word}
                  </Button>
                ))}
              </fieldset>
            );
          })}
          <Button
            busy={busy}
            className="fy-ask-longer__go"
            disabled={disabled || chosen === undefined}
            onClick={() => chosen !== undefined && onPick(chosen.label)}
            type="button"
            variant="primary"
          >
            {chosen?.label ?? 'Pick for whom and for how long'}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The choices of a page with the grouped ones folded: the first member of a group stands where the group begins and shows the one button;
 * the others are gone from the row. `groups` is what the ask says of its own options (`undefined` where there is none: nothing changes).
 */
export function foldGroups(
  choices: readonly AskChoice[],
  groups: ReadonlyMap<string, { readonly group: string; readonly pick: readonly [string, string] }> | undefined,
  press: (choice: AskChoice) => void,
  pressed: string | null,
): readonly AskChoice[] {
  if (groups === undefined || groups.size === 0) return choices;
  const seen = new Set<string>();
  const folded: AskChoice[] = [];
  for (const choice of choices) {
    const own = groups.get(choice.label);
    if (own === undefined) {
      folded.push(choice);
      continue;
    }
    if (seen.has(own.group)) continue;
    seen.add(own.group);
    const members = choices.filter(each => groups.get(each.label)?.group === own.group);
    const options = members.map(each => ({ label: each.label, pick: groups.get(each.label)?.pick ?? own.pick }));
    folded.push({
      key: `group:${own.group}`,
      label: own.group,
      onPress: () => undefined,
      custom: disabled => (
        <LongerGroup
          busy={members.some(each => each.key === pressed)}
          disabled={disabled}
          name={own.group}
          onPick={label => {
            const member = members.find(each => each.label === label);
            if (member !== undefined) press(member);
          }}
          options={options}
        />
      ),
    });
  }
  return folded;
}

/** What an ask says of its options: the label of each that belongs to a group, with its group and two words. */
export function groupsOf(
  options:
    | readonly {
        readonly label: string;
        readonly group?: string | undefined;
        readonly pick?: readonly [string, string] | undefined;
      }[]
    | undefined,
): ReadonlyMap<string, { readonly group: string; readonly pick: readonly [string, string] }> | undefined {
  const found = new Map<string, { readonly group: string; readonly pick: readonly [string, string] }>();
  for (const option of options ?? [])
    if (option.group !== undefined && option.pick !== undefined)
      found.set(option.label, { group: option.group, pick: option.pick });
  return found.size === 0 ? undefined : found;
}
