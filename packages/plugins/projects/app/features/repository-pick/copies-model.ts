/**
 * THE ROWS OF A COPY, as the page draws them: one row per repository, each with its own words. The states come from the daemon's
 * copy job (a stand-in until that sha is joined); this file only turns a state into words, so every sentence is one place.
 */

export type CopyState =
  /** The repository is in the project's folder. */
  | { readonly kind: 'here'; readonly folder: string }
  /** Waiting for the ones before it. */
  | { readonly kind: 'next' }
  /** Running; `percent` and `size` only when the daemon knows them. */
  | { readonly kind: 'copying'; readonly percent?: number; readonly size?: string }
  /** Did not copy: the plain reason; Try again starts the copy anew. */
  | { readonly kind: 'failed'; readonly reason: string }
  /** Cancelled by the person; `words` are the daemon's own when it says more than "Cancelled." (a part left in a folder is named). */
  | { readonly kind: 'cancelled'; readonly words?: string }
  /** The repository is there but files are missing (the daemon lists them): Try again. */
  | { readonly kind: 'missing'; readonly files: readonly string[] }
  /** The daemon says the repository is in the folder but not all files are: its own words, Try again. */
  | { readonly kind: 'incomplete'; readonly words: string }
  /** The repository is there and these files are not as in it (somebody's own file; nothing was replaced): no button. */
  | { readonly kind: 'different'; readonly files: readonly string[] };

export interface CopyRow {
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly state: CopyState;
}

/** At most five names, then "and 12 more". */
export const nameFiles = (files: readonly string[]): string => {
  const shown = files.slice(0, 5).join(', ');
  const rest = files.length - 5;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
};

export const rowWords = (state: CopyState): string => {
  switch (state.kind) {
    case 'here':
      return `Here, in ${state.folder}`;
    case 'next':
      return 'Next';
    case 'copying':
      return [
        'Copying',
        ...(state.percent === undefined ? [] : [`${Math.round(state.percent)}%`]),
        ...(state.size === undefined ? [] : [state.size]),
      ].join(' · ');
    case 'failed':
      return `Not copied: ${state.reason}`;
    case 'cancelled':
      return state.words ?? 'Not copied: you cancelled it';
    case 'incomplete':
      return state.words;
    case 'missing':
      return `The repository is here, but these files are missing: ${nameFiles(state.files)}.`;
    case 'different':
      return `The repository is here. These files are not as in the repository: ${nameFiles(state.files)}.`;
  }
};

/** Which of the buttons a row has. */
export const rowAction = (state: CopyState): 'cancel' | 'retry' | 'none' =>
  state.kind === 'copying' || state.kind === 'next'
    ? 'cancel'
    : state.kind === 'failed' || state.kind === 'cancelled' || state.kind === 'missing' || state.kind === 'incomplete'
      ? 'retry'
      : 'none';

/** Nothing of them is here: the account is still linked, and the page says so with the way to take it off. */
export const noneHere = (rows: readonly CopyRow[]): boolean =>
  rows.length > 0 && rows.every(row => row.state.kind === 'failed' || row.state.kind === 'cancelled');
