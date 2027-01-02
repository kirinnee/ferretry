import type { BrowserPlace } from '../../contract/port.ts';
import { BrowserSessionError } from './service.ts';

/**
 * BROWSERS THAT STAND ON ANOTHER COMPUTER UNDER THE OWNER'S YES, one for each yes (docs/remotes.md). Beside the identities of `browsers.yaml`
 * they are nobody's profile: no file can name one, no call without a name lands in one, and nothing that is stored here goes into one.
 */

/** What an identity of `browsers.yaml` can never be called, so neither is taken for the other. */
const MARK = '@';
export const placeKey = (key: string): string => `${MARK}${key}`;
export const isPlace = (identity: string): boolean => identity.startsWith(MARK);

/** How a page in it is labelled where a page says which browser it is in: `on-office-box`. */
export const placeTag = ({ name }: Pick<BrowserPlace, 'name'>): string =>
  `on-${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')}`
    .slice(0, 32)
    .replace(/-$/u, '');

/** As much of the label as leaves room for the piece below: a page id's beginning is an identity key's length at most (`./page-id.ts`). */
const LABEL_MAX = 23;
const PIECE = 8;
/**
 * How the names of a browser's pages begin: the label, and a piece nobody had before. Labels are not one computer's alone (two are called alike,
 * and a name without Latin letters has none), and a page is found by its id, so two browsers must never have one id.
 */
export const pagePrefix = (tag: string): string => {
  const piece = [...crypto.getRandomValues(new Uint8Array(PIECE))].map(byte => (byte % 36).toString(36)).join('');
  return `${tag.slice(0, LABEL_MAX).replace(/-$/u, '')}-${piece}-`;
};

export const NOT_THERE =
  'No stored secret goes to a worker computer, so nothing of it is typed, pasted or copied on a page there. Use browser_ask_owner: the person types it into the page.';
/** Secure typing, pasting and copying: all of them carry what the daemon keeps secret. */
export const refusedThere = (): never => {
  throw new BrowserSessionError('conflict', NOT_THERE);
};

/** Every text in an act, and each once more as it reads when an address's `%40` and `+` are written back. */
export function wordsOf(act: unknown): readonly string[] {
  const words: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      words.push(value);
      try {
        const plain = decodeURIComponent(value.replaceAll('+', ' '));
        if (plain !== value) words.push(plain);
      } catch {
        // No writing of an address: it was looked at as it is.
      }
    } else if (typeof value === 'object' && value !== null) Object.values(value).forEach(walk);
  };
  walk(act);
  return words;
}

/** The last look at what goes there: a stored secret in it, or stored secrets that cannot be read, and it stays here. */
export async function assertMayGo(place: Pick<BrowserPlace, 'secretsIn'>, act: unknown): Promise<void> {
  const words = wordsOf(act);
  if (words.length === 0) return;
  const names = await place.secretsIn(words);
  if (names === undefined)
    throw new BrowserSessionError(
      'conflict',
      'Not done: the stored secrets could not be read, so nobody can say that none is in it.',
    );
  if (names.length > 0)
    throw new BrowserSessionError(
      'conflict',
      `Not done: it holds the stored secret ${names.join(', ')}. No stored secret goes to a worker computer.`,
    );
}
