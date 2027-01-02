/**
 * A PAGE IN A BROWSER ON A WORKER COMPUTER says so in two words every screen already has: its identity (`on-office-box`) and its id, which begins
 * with that label and a piece nobody had before. Both are made and read here, so the daemon that writes them and the app that reads them agree.
 */

/** As much of the label as leaves room for the piece: a page id's beginning is an identity key's length at most. */
const LABEL_MAX = 23;
const PIECE = /^-[a-z0-9]{8}-/u;
export const AWAY_PIECE_CHARS = 8;
const LABEL = 'on-';

const beginning = (tag: string): string => tag.slice(0, LABEL_MAX).replace(/-$/u, '');

/** How the ids of that browser's pages begin. */
export const awayPrefix = (tag: string, piece: string): string => `${beginning(tag)}-${piece}-`;

/** The computer a page stands on, as its label has it, or nothing for a page of this one. An identity of the owner's that begins alike has no such id. */
export function awayComputer(page: {
  readonly id: string;
  readonly identity?: string | undefined;
}): string | undefined {
  const { id, identity = '' } = page;
  const front = beginning(identity);
  if (!`${identity}-`.startsWith(LABEL) || !id.startsWith(front) || !PIECE.test(id.slice(front.length)))
    return undefined;
  return identity.slice(LABEL.length) || 'another computer';
}
