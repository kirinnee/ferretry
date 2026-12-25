/**
 * WHAT THE OWNER'S YES ALSO DOES, in his words: the lines of the approval item under "Your yes also:". A plan that joins or
 * replaces a task, or waits for one, says so BEFORE the button, so a yes is never a surprise on another task.
 *
 * Pure: the caller hands over what each named task is (its title, whether a ferret is building it). At 390 pixels a line holds about
 * forty letters, so a task's name is cut at {@link YES_TITLE_SHOWN} and at most {@link YES_ROWS_SHOWN} rows are drawn, then
 * "and N more".
 */
import type { FitsKind } from './fits.ts';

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
  const task = `&${row.id} ${clip(row.title)}`;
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

/** The heading and one bullet per row; nothing at all when no row is given. */
export const yesAlsoLines = (rows: readonly YesRow[]): readonly string[] => {
  if (rows.length === 0) return [];
  const shown = rows.slice(0, YES_ROWS_SHOWN).map(row => `- ${rowText(row)}`);
  const more = rows.length - shown.length;
  return [YES_ALSO_HEADING, ...shown, ...(more > 0 ? [`- and ${String(more)} more`] : [])];
};
