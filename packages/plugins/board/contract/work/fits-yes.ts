/**
 * WHAT THE OWNER'S YES ALSO DOES, in his words: the lines of the approval item under "Your yes also:". A plan that joins or
 * replaces a task, or waits for one, says so BEFORE the button, so a yes is never a surprise on another task.
 *
 * Pure: the caller hands over what each named task is (its title, whether a ferret is building it). At 390 pixels a line holds about
 * forty letters, so a task's name is cut at {@link YES_TITLE_SHOWN} and at most {@link YES_ROWS_SHOWN} rows are drawn, then
 * "and N more".
 */
import type { FitsKind, FitsLine } from './fits.ts';

const YES_ALSO_HEADING = 'Your yes also:';
const YES_TITLE_SHOWN = 28;
const YES_ROWS_SHOWN = 3;

/** One line of a plan's section with what its task is now. */
export interface YesRow {
  readonly kind: Exclude<FitsKind, 'nothing'>;
  /** `F9`, without the sigil. */
  readonly id: string;
  readonly title: string;
  /** A ferret is building it now. */
  readonly building: boolean;
}

const clip = (text: string): string => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length <= YES_TITLE_SHOWN ? flat : `${flat.slice(0, YES_TITLE_SHOWN - 1).trimEnd()}…`;
};

const rowText = (row: YesRow): string => {
  const task = clip(row.title);
  switch (row.kind) {
    case 'replaces':
      return `closes ${task}: this one replaces it`;
    case 'joins':
      return row.building
        ? `makes this a part of ${task}, which is being built: this part waits for it`
        : `makes this a part of ${task}`;
    case 'waits':
      return `starts only after ${task} is done`;
  }
};

const PLAN_HEADING = 'How it fits the open work:';

/**
 * The plan's own line or lines, as the owner reads them BEFORE the yes: what it joins, replaces or waits for (the task's name as it is now)
 * or that it stands alone and what was looked at. `titleOf` gives a named task's title (`undefined` when it is gone).
 */
export const fitsPlanLines = (
  lines: readonly FitsLine[],
  titleOf: (id: string) => string | undefined,
): readonly string[] => {
  if (lines.length === 0) return [];
  const one = (line: FitsLine): string => {
    const why = line.why.length > 160 ? `${line.why.slice(0, 159).trimEnd()}…` : line.why;
    const marked = line.byFerretry ? `${why} (written by Ferretry)` : why;
    if (line.kind === 'nothing' || line.task === undefined) return `- stands alone: ${marked}`;
    const title = titleOf(line.task);
    const task = title === undefined ? 'a task no longer on the board' : clip(title);
    const verb = line.kind === 'waits' ? 'waits for' : line.kind;
    return `- ${verb} ${task}: ${marked}`;
  };
  return [PLAN_HEADING, ...lines.map(one)];
};

/** The heading and one bullet per row; nothing at all when no row is given. */
export const yesAlsoLines = (rows: readonly YesRow[]): readonly string[] => {
  if (rows.length === 0) return [];
  // What CLOSES a task comes first: it must never be what falls into "and N more".
  const closingFirst = [...rows.filter(row => row.kind === 'replaces'), ...rows.filter(row => row.kind !== 'replaces')];
  const shown = closingFirst.slice(0, YES_ROWS_SHOWN).map(row => `- ${rowText(row)}`);
  const more = rows.length - shown.length;
  return [YES_ALSO_HEADING, ...shown, ...(more > 0 ? [`- and ${String(more)} more`] : [])];
};
