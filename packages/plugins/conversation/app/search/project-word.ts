/**
 * `+handle` IN THE WORK SEARCH: one `+handle` anywhere in the words narrows the search to that project's cards and is taken
 * out of the words. Only a handle the machine knows counts; an unknown one, a second one and an escaped one (`\+ferretry`)
 * stay ordinary words. The filter narrows CARDS only: agenda items are not in a project, so they pass it (the bar says so).
 */

/** The same shape the grammar reads (`+` then a handle) as one whole word; a trailing full stop or comma is not part of it. */
const PROJECT_WORD = /^\+([A-Za-z][A-Za-z0-9-]{0,62})$/u;

export interface ProjectWord {
  /** The words left to search, single-spaced. */
  readonly words: string;
  /** The project the one `+handle` named, as its id; absent when none counted. */
  readonly project?: string;
  /** That handle as written (lower case), for the sentence that says what was narrowed. */
  readonly handle?: string;
}

/** Takes the first known `+handle` out of `text`. `handles` maps a handle (current or old) to the project's id. */
export const takeProjectWord = (text: string, handles: ReadonlyMap<string, string> | undefined): ProjectWord => {
  const words = text
    .trim()
    .split(/\s+/u)
    .filter(word => word !== '');
  if (handles === undefined || handles.size === 0) return { words: words.join(' ') };
  const at = words.findIndex(word => {
    const handle = PROJECT_WORD.exec(word)?.[1]?.toLowerCase();
    return handle !== undefined && handles.has(handle);
  });
  if (at === -1) return { words: words.join(' ') };
  const handle = (PROJECT_WORD.exec(words[at] ?? '')?.[1] ?? '').toLowerCase();
  const project = handles.get(handle);
  if (project === undefined) return { words: words.join(' ') };
  return { words: words.filter((_, index) => index !== at).join(' '), project, handle };
};
