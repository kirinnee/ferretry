import { type CSSProperties, type UIEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useHighlight } from '../prose/highlight.ts';
import { type HunkColour, hunkColour } from './block-colour.ts';
import { type DiffHunk, type DiffSide, findLine, takeLines } from './diff-hunks.ts';
import { type LineExtras, LongHunk, SplitHunk, UnifiedHunk } from './diff-rows.tsx';

/** How many diff lines a file draws at first, and (doubling) at each "Show more": a long diff costs what is on screen. */
export const FIRST_LINES = 200;

/** Letters a tab takes, in the drawing (`.fy-diff`) and in the width of the longest line. */
const TAB = 2;

/** The longest line, in letters: every part of a file that scrolls sideways is as wide as it, so they all move together to the same end. */
const longestLine = (hunks: readonly DiffHunk[]): number => {
  let longest = 0;
  for (const hunk of hunks)
    for (const { text } of hunk.lines) {
      // Counted only where the tabs could matter: 20,000 lines are looked at once.
      const tabs = text.includes('\t') ? text.split('\t').length - 1 : 0;
      longest = Math.max(longest, text.length + tabs * (TAB - 1));
    }
  return longest;
};

/** The largest line number, in digits: both number columns are as wide as it. */
const digitsOf = (hunks: readonly DiffHunk[]): number => {
  const last = hunks.at(-1);
  return String(last === undefined ? 0 : Math.max(last.oldStart + last.oldCount, last.newStart + last.newCount)).length;
};

export interface DiffLinesProps {
  readonly hunks: readonly DiffHunk[];
  readonly path: string;
  /** A highlighter id (`langFromPath`); none leaves the text plain. */
  readonly lang: string | undefined;
  /** Two halves (the reader's choice AND the room for it). */
  readonly split: boolean;
  readonly wrap: boolean;
  /** Draws something under a line (review threads). */
  readonly extras?: LineExtras | undefined;
  /** A line somebody is on their way to: the window reaches it, however far down it is. */
  readonly reach?: { readonly side: DiffSide; readonly line: number | undefined } | undefined;
}

/** THE LINES OF ONE FILE'S DIFF, for every place that shows one: a window of them at a time, split or in one column, wrapped or not. */
export function DiffLines({ hunks, path, lang, split, wrap, extras, reach }: DiffLinesProps) {
  const [budget, setBudget] = useState(FIRST_LINES);
  const needed = useMemo(() => {
    const at = reach?.line === undefined ? undefined : findLine({ hunks }, reach.side, reach.line);
    if (at === undefined) return 0;
    return hunks.slice(0, at.hunk).reduce((sum, hunk) => sum + hunk.lines.length, 0) + at.index + 1;
  }, [hunks, reach]);
  const visible = useMemo(() => takeLines(hunks, Math.max(budget, needed)), [hunks, budget, needed]);
  const highlight = useHighlight(lang);
  // Colour is worked out from a hunk's first line to the last one DRAWN, never past it: a new file of 5,000 lines is one hunk, and its colour
  // would hold the page for a second. What it reads always begins at the hunk's beginning, so a comment over many lines is right on each. Past
  // the highlighter's limit the lines that came last stay plain, and the ones that had their colour keep it.
  const colourOfHunk = useMemo(() => {
    const held = new WeakMap<DiffHunk, { readonly rows: number; readonly colour: HunkColour }>();
    return (whole: DiffHunk, rows: number): HunkColour => {
      const known = held.get(whole);
      if (known !== undefined && known.rows >= rows) return known.colour;
      const made = hunkColour({ ...whole, lines: whole.lines.slice(0, rows) }, lang, highlight);
      const colour =
        known === undefined
          ? made
          : {
              old: made.old.size === 0 ? known.colour.old : made.old,
              new: made.new.size === 0 ? known.colour.new : made.new,
            };
      held.set(whole, { rows, colour });
      return colour;
    };
  }, [lang, highlight]);
  const letters = useMemo(() => (wrap ? 0 : longestLine(hunks)), [hunks, wrap]);
  const digits = useMemo(() => digitsOf(hunks), [hunks]);

  // Lines that run on: every part of the file moves with the one the reader moves, so the halves and the hunks stay under each other.
  const body = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  const put = useRef(new WeakMap<Element, number>());
  const follow = (leader: Element | undefined): void => {
    for (const pane of body.current?.querySelectorAll('[data-diff-pane]') ?? []) {
      if (pane === leader || Math.abs(pane.scrollLeft - place.current) < 1) continue;
      pane.scrollLeft = place.current;
      // What it really took: a part that ends sooner must not pull the others back when it says it moved.
      put.current.set(pane, pane.scrollLeft);
    }
  };
  const onScrollCapture = (event: UIEvent<HTMLDivElement>): void => {
    const pane = event.target;
    if (!(pane instanceof Element) || !pane.hasAttribute('data-diff-pane')) return;
    const was = put.current.get(pane);
    put.current.delete(pane);
    if (was !== undefined && Math.abs(was - pane.scrollLeft) < 1) return;
    place.current = pane.scrollLeft;
    follow(pane);
  };
  // Parts that came with "Show more", or with the other layout, begin where the rest stands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the drawn rows are the trigger; `follow` reads refs only
  useLayoutEffect(() => {
    if (wrap) place.current = 0;
    else if (place.current > 0) follow(undefined);
  }, [visible, split, wrap]);

  const Hunk = split ? SplitHunk : UnifiedHunk;
  return (
    <>
      <div
        className="fy-diff min-w-0"
        data-diff-body={split ? 'split' : 'unified'}
        data-diff-wrap={wrap ? 'on' : 'off'}
        onScrollCapture={onScrollCapture}
        ref={body}
        style={{ '--fy-diff-digits': Math.max(4, digits), '--fy-diff-letters': letters } as CSSProperties}
      >
        {visible.hunks.map((hunk, index) => {
          const drawn = {
            colour: colourOfHunk(hunks[index] ?? hunk, hunk.lines.length),
            extras,
            hunk,
            lang,
            path,
          };
          // biome-ignore lint/suspicious/noArrayIndexKey: the hunks of one diff never reorder
          return wrap ? <Hunk key={index} {...drawn} /> : <LongHunk key={index} {...drawn} split={split} />;
        })}
      </div>
      {visible.hidden === 0 ? null : (
        <p className="m-0 px-3 py-2 text-meta text-muted" data-diff-more={visible.hidden}>
          {visible.hidden.toLocaleString('en-US')} more lines in this file.{' '}
          <button
            className="bg-transparent p-0 text-accent hover:underline"
            onClick={() => setBudget(value => Math.max(value, needed) * 2)}
            type="button"
          >
            Show more
          </button>
        </p>
      )}
    </>
  );
}
