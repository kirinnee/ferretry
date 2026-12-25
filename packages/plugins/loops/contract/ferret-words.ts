import { visibleControls } from '@ferretry/kernel/contract';

/**
 * How a ferret is named to a person or to a lead in a sentence: by its call name, and when no name is known by its id in backticks.
 * Never a bare id (an id is not a word anybody can read or say), and never the machinery's own words ("transcript", "background reader").
 */
/** The most visible characters of a call name that a sentence carries. */
const FERRET_NAME_CHARS = 40;

/**
 * A call name as a sentence may carry it. A name is chosen by a ferret or a brief, so it can hold anything: hidden characters are made
 * visible (the kernel's one rule), every run of white space is one space, a double quote never closes the quotes around it, and it is cut
 * at FERRET_NAME_CHARS visible characters. Nothing left: no name.
 */
export const cleanFerretName = (name: string | undefined): string => {
  const flat = visibleControls(name ?? '')
    .replace(/\s+/gu, ' ')
    .replaceAll('"', "'")
    .trim();
  const chars = [...flat];
  return chars.length > FERRET_NAME_CHARS ? `${chars.slice(0, FERRET_NAME_CHARS).join('').trimEnd()}…` : flat;
};

export const ferretWho = (name: string | undefined, id: string): string => {
  const clean = cleanFerretName(name);
  return clean !== '' ? clean : `\`${id}\``;
};

/** The ferret named where a person must be sure WHICH one (a passkey is asked for it): "Maple" (`id`); no name: the id alone. */
export const ferretNamed = (name: string | undefined, id: string): string => {
  const clean = cleanFerretName(name);
  return clean === '' ? `\`${id}\`` : `"${clean}" (\`${id}\`)`;
};

/** "peggie", "peggie and nova", "peggie, nova and kit". */
const nameList = (whos: readonly string[]): string =>
  whos.length <= 1 ? (whos[0] ?? '') : `${whos.slice(0, -1).join(', ')} and ${whos[whos.length - 1] ?? ''}`;

/** The plain words for "Usage has not read these ferrets' spend yet": never "transcript", "reader" or "membership". */
export const spendNotReadWords = (whos: readonly string[]): string =>
  `We do not know yet what ${nameList(whos)} ${whos.length > 1 ? 'have' : 'has'} spent. We check again by ourselves.`;

/** The five-minute stop for the same ferrets. */
export const spendStopWords = (whos: readonly string[]): string =>
  `Stopped: for five minutes we could not find out what ${nameList(whos)} ${whos.length > 1 ? 'have' : 'has'} spent.`;

/** A sentence that names a ferret must not carry a bare id (`name-0123abcd`): this is what the row looks for. */
export const BARE_FERRET_ID = /(?<!`)\b[a-z0-9]{6,12}-[0-9a-f]{8}\b(?!`)/u;
