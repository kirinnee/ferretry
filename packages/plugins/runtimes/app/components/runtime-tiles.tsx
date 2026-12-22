/**
 * EVERY RUNTIME OF THE MACHINE, ON THE PAGE AT ONCE (owner, 2026-12-21: "for runtime, i rather it shows all configured
 * runtimes"): one tile each, in three columns that share their edges with the fields above, one column on a phone. The name,
 * then its quota and login in one quiet line. One that cannot be chosen now stays in view, greyed, and says only why.
 *
 * A RADIO GROUP (https://www.w3.org/WAI/ARIA/apg/patterns/radio/): one Tab stop, the arrows (and Home / End) move the choice and
 * the focus together and step over the greyed ones. The chosen tile is marked by its filled ring and its border, not by
 * colour alone.
 */

import { Ban } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { accountHealthView } from '../lib/account-health-view.ts';
import type { AccountPickerOption } from '../lib/daemon-picker-model.ts';
import { tileFacts } from '../lib/runtime-tile-model.ts';
import { cn } from '../ui.ts';

const FACT_TONE = { muted: 'text-muted', warn: 'text-warn', err: 'text-err' } as const;
const HEALTH_TONE = { ok: 'text-ok', bad: 'text-err', warn: 'text-warn', muted: 'text-muted' } as const;

export interface RuntimeTile {
  readonly option: AccountPickerOption;
  /** Why it cannot be chosen now; `null` when it can. */
  readonly blocked: string | null;
  /** Its usage reading is too old to trust: it can be chosen, and says so in place of its figures. */
  readonly old: boolean;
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
}

const STEP: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function RuntimeTiles({ id, labelId, tiles, value, now, onChange }: RuntimeTilesProps): ReactNode {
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
    <div
      aria-labelledby={labelId}
      className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-x-4"
      data-runtime-tiles=""
      id={id}
      role="radiogroup"
    >
      {tiles.map(({ option, blocked, old }) => {
        const on = option.wrapper === value;
        const health = option.health === null ? null : accountHealthView(option.health, now, option.credentialStore);
        const facts = tileFacts(option, now, old);
        return (
          // biome-ignore lint/a11y/useSemanticElements: the APG radio pattern on buttons, as SegmentedChoice: a native radio cannot be drawn as a tile and keep this focus ring
          <button
            aria-checked={on}
            className={cn(
              'flex min-h-[3.5rem] min-w-0 items-start gap-2 rounded-panel border px-control-x py-row-y text-left transition-colors',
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
                  'mt-[0.2em] flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                  on ? 'border-accent' : 'border-border-strong',
                )}
              >
                {on ? <span className="h-2 w-2 rounded-full bg-accent" /> : null}
              </span>
            ) : (
              <Ban aria-hidden="true" className="mt-[0.2em] shrink-0 text-muted" size={16} />
            )}
            <span className="block min-w-0 flex-1">
              <span
                className={cn(
                  'block min-w-0 text-ui [overflow-wrap:anywhere]',
                  blocked === null ? 'font-medium text-fg' : 'text-muted',
                )}
              >
                {option.displayName}
              </span>
              {blocked === null ? (
                <span className="flex flex-wrap gap-x-2 text-meta leading-base">
                  {facts.map(part => (
                    <span
                      className={FACT_TONE[part.tone]}
                      key={part.text}
                      {...(part.title === undefined ? {} : { title: part.title })}
                    >
                      {part.text}
                    </span>
                  ))}
                  {health === null ? null : (
                    <span className={HEALTH_TONE[health.tone]} title={health.detail}>
                      {health.label.toLowerCase()}
                    </span>
                  )}
                </span>
              ) : (
                <span
                  className="block text-meta leading-base text-muted [overflow-wrap:anywhere]"
                  data-runtime-blocked={option.wrapper}
                >
                  {blocked}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
