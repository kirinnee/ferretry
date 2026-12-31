/**
 * EVERY RUNTIME A FERRET CAN START ON, ON THE PAGE AT ONCE (owner, 2026-12-21: "for runtime, i rather it shows all configured
 * runtimes"), the one with the most left first: one tile each, in three columns that share their edges with the fields above,
 * one column on a phone. Each says what its row in Settings says: name, harness, login and model, and what is left as one number.
 *
 * WHAT CANNOT BE CHOSEN IS ONE LINE under them ("5 need setup"), which opens to each one's reason and the way to fix it: half
 * the page was once runtimes nobody could press. One that runs out WHILE somebody looks greys in its place instead of jumping.
 *
 * A RADIO GROUP (https://www.w3.org/WAI/ARIA/apg/patterns/radio/): one Tab stop, the arrows (and Home / End) move the choice and
 * the focus together and step over the greyed ones. The chosen tile is marked by its filled ring and its border, not by
 * colour alone.
 */

import { Ban } from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, type ReactNode, useRef } from 'react';
import { Fold, UsageTrack, usageTone } from '@ferretry/app/ui';
import type { AccountPickerOption } from '../lib/daemon-picker-model.ts';
import { cardWords, foldedWords } from '../lib/runtime-tile-model.ts';
import { cn } from '../ui.ts';
import './runtime-words.css';

interface RuntimeTile {
  readonly option: AccountPickerOption;
  /** Why it cannot be chosen now; `null` when it can. */
  readonly blocked: string | null;
  /** Its usage reading is too old to trust: it can be chosen, and says so in place of its figures. */
  readonly old: boolean;
}

/**
 * A card is three lines, the same on every one and at the same places: the runtime's name and, at the right end, what is left on its login as
 * one number (the window that runs out first); the model and the harness; a thin bar of what is left and when it refills. A login nobody read
 * says "Not read yet" in grey at the place of the number and has an empty bar with a dashed edge: never 100 and never 0. Long words wrap, a name
 * never goes under the number, and nothing is cut with dots.
 */
function Card({
  option,
  now,
  old,
}: {
  readonly option: AccountPickerOption;
  readonly now: number;
  readonly old: boolean;
}): ReactNode {
  const card = cardWords(option, now, old);
  return (
    <span className="fy-rt-card">
      <span className="fy-rt-card__first">
        <span className="fy-rt-card__name">{card.name}</span>
        <span
          className="fy-rt-card__left"
          data-state={card.left === undefined ? 'unread' : 'read'}
          {...(card.left === undefined ? {} : { 'data-tone': usageTone(card.left) })}
        >
          {card.leftWords}
        </span>
      </span>
      <span className="fy-rt-card__second">{card.second}</span>
      <span className="fy-rt-card__third">
        <span
          className="fy-usage-bar fy-rt-card__bar"
          {...(card.left === undefined ? {} : { 'data-tone': usageTone(card.left) })}
        >
          <UsageTrack {...(card.left === undefined ? {} : { left: card.left })} />
        </span>
        {card.problem !== undefined ? (
          <span className="fy-rt-card__problem">{card.problem}</span>
        ) : card.refill === undefined ? null : (
          <span className="fy-rt-card__refill">{card.refill}</span>
        )}
      </span>
    </span>
  );
}

/** The runtimes that cannot be chosen, folded to one line that says how many and why. */
function FoldedTiles({
  tiles,
  href,
  onFollow,
}: Pick<RuntimeTilesProps, 'tiles'> & Pick<RuntimeTilesProps, 'href' | 'onFollow'>): ReactNode {
  if (tiles.length === 0) return null;
  return (
    <Fold id="runtimes-blocked" level={3} title={foldedWords(tiles.map(tile => tile.option))}>
      <ul className="m-0 grid list-none gap-2 p-0 pl-6">
        {tiles.map(({ option, blocked }) => (
          <li className="min-w-0 text-ui leading-base text-muted [overflow-wrap:anywhere]" key={option.wrapper}>
            <span className="block font-medium text-fg">
              {option.displayName} ({option.toolName})
            </span>{' '}
            <span data-runtime-blocked={option.wrapper}>{blocked}</span>
          </li>
        ))}
        {href === undefined ? null : (
          <li>
            <a
              className="inline-flex min-h-[44px] items-center font-semibold text-accent underline"
              href={href}
              onClick={onFollow}
            >
              Set them up in Settings
            </a>
          </li>
        )}
      </ul>
    </Fold>
  );
}

export interface RuntimeTilesProps {
  readonly id: string;
  /** The page's visible label element, which names the group. */
  readonly labelId: string | undefined;
  readonly tiles: readonly RuntimeTile[];
  /** The chosen runtime's wrapper; empty when none is. */
  readonly value: string;
  readonly now: number;
  readonly onChange: (wrapper: string) => void;
  /** Those that cannot be chosen, drawn as one line under the group. */
  readonly folded: readonly RuntimeTile[];
  /** Settings › Runtimes of this computer, where what is missing can be fixed; absent when no computer is named. */
  readonly href?: string | undefined;
  readonly onFollow?: ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}

const STEP: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function RuntimeTiles({
  id,
  labelId,
  tiles,
  value,
  now,
  onChange,
  folded,
  href,
  onFollow,
}: RuntimeTilesProps): ReactNode {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const open = tiles.filter(tile => tile.blocked === null).map(tile => tile.option.wrapper);
  const tabbable = open.includes(value) ? value : open[0];

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, from: string): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = open.indexOf(from);
    const step = STEP[event.key];
    const to =
      step !== undefined
        ? (at + step + open.length) % open.length
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? open.length - 1
            : -1;
    const next = open[to];
    if (next === undefined) return;
    event.preventDefault();
    if (next !== value) onChange(next);
    buttons.current.get(next)?.focus();
  };

  return (
    <>
      <div className="fy-rt-box">
        <div aria-labelledby={labelId} className="fy-rt-grid" data-runtime-tiles="" id={id} role="radiogroup">
          {tiles.map(({ option, blocked, old }) => {
            const on = option.wrapper === value;
            return (
              // biome-ignore lint/a11y/useSemanticElements: the APG radio pattern on buttons, as SegmentedChoice: a native radio cannot be drawn as a tile and keep this focus ring
              <button
                aria-checked={on}
                className={cn(
                  'flex min-h-[4.5rem] min-w-0 items-start gap-2 rounded-panel border px-control-x py-row-y text-left transition-colors',
                  // The shell fades every raw disabled button; these words are where a person learns why, so they stay readable.
                  'disabled:!opacity-100',
                  'focus-visible:outline-focus focus-visible:outline-offset-focus',
                  blocked !== null
                    ? 'cursor-not-allowed border-dashed border-border bg-transparent'
                    : on
                      ? 'border-accent bg-surface'
                      : 'border-border bg-surface hover:border-border-strong',
                )}
                data-runtime-tile={option.wrapper}
                disabled={blocked !== null}
                key={option.wrapper}
                // Pressed even when already on: a runtime that was filled in becomes the one the person chose.
                onClick={() => onChange(option.wrapper)}
                onKeyDown={event => onKeyDown(event, option.wrapper)}
                ref={node => {
                  if (node === null) buttons.current.delete(option.wrapper);
                  else buttons.current.set(option.wrapper, node);
                }}
                role="radio"
                tabIndex={option.wrapper === tabbable ? 0 : -1}
                type="button"
              >
                {blocked === null ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                      on ? 'border-accent' : 'border-border-strong',
                    )}
                  >
                    {on ? <span className="h-2 w-2 rounded-full bg-accent" /> : null}
                  </span>
                ) : (
                  <Ban aria-hidden="true" className="mt-[2px] shrink-0 text-muted" size={16} />
                )}
                {blocked === null ? (
                  <Card option={option} now={now} old={old} />
                ) : (
                  <span className="block min-w-0 flex-1 text-muted [overflow-wrap:anywhere]">
                    <span className="block text-ui">
                      {option.displayName} ({option.toolName})
                    </span>
                    <span className="block text-meta leading-base" data-runtime-blocked={option.wrapper}>
                      {blocked}
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <FoldedTiles tiles={folded} href={href} onFollow={onFollow} />
    </>
  );
}
