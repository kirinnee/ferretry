/**
 * How a ferret is named to a person or to a lead in a sentence: by its call name, and when no name is known by its id in backticks.
 * Never a bare id (an id is not a word anybody can read or say), and never the machinery's own words ("transcript", "background reader").
 */
export const ferretWho = (name: string | undefined, id: string): string =>
  name !== undefined && name.trim() !== '' ? name.trim() : `\`${id}\``;

/** "peggie", "peggie and nova", "peggie, nova and kit". */
export const nameList = (whos: readonly string[]): string =>
  whos.length <= 1 ? (whos[0] ?? '') : `${whos.slice(0, -1).join(', ')} and ${whos[whos.length - 1] ?? ''}`;

/** The plain words for "Usage has not read these ferrets' spend yet": never "transcript", "reader" or "membership". */
export const spendNotReadWords = (whos: readonly string[]): string =>
  `We do not know yet what ${nameList(whos)} ${whos.length > 1 ? 'have' : 'has'} spent. We check again by ourselves.`;

/** The five-minute stop for the same ferrets. */
export const spendStopWords = (whos: readonly string[]): string =>
  `Stopped: for five minutes we could not find out what ${nameList(whos)} ${whos.length > 1 ? 'have' : 'has'} spent.`;

/** A sentence that names a ferret must not carry a bare id (`name-0123abcd`): this is what the row looks for. */
export const BARE_FERRET_ID = /(?<!`)\b[a-z0-9]{6,12}-[0-9a-f]{8}\b(?!`)/u;
