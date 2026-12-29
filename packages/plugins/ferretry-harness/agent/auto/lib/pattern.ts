/**
 * A TEXT THAT CAN BE A PATTERN (`src/*.ts`, `app/[id].tsx`): it is no name on the disk, or it is one all the same. What it finds only the disk
 * can say (`adapters/patterns.ts`); this says which names it could mean. Pure.
 */
import { isUnknown, UNKNOWN } from './places.ts';

/** Stands in a path for folders of any depth that a program itself looks through (`find`): no shell writes it, and no link is followed. */
export const DEEP = `**${UNKNOWN}`;

/** Whether the text can be a pattern. It may as well be the very name: `app/[id].tsx`. */
export const isPattern = (path: string): boolean => /[*?[{]/u.test(path);

/** What is written in a way that is not known here (`**`, `[[:digit:]]`, `@(a|b)`, a backslash): it may be any name. */
export const isAny = (piece: string): boolean => /\*\*|\[[:.=]|\\|[@?+*!]\(|^!/u.test(piece);

/** The part of the path before the first sign of a pattern: what it finds lies in there. */
export const front = (path: string): string => {
  const pieces = path.split('/');
  const at = pieces.findIndex(isPattern);
  return at === -1 ? path : pieces.slice(0, at).join('/');
};

/** Whether one of them is a pattern, or may be anything, that can mean the other, a name. */
const means = (piece: string, name: string): boolean =>
  isAny(piece) || /[{}]/u.test(piece) || isUnknown(piece) || (isPattern(piece) && new Bun.Glob(piece).match(name));

/** Whether one piece of a path that may be a pattern can be that name, which may be one too. */
export const isPiece = (piece: string, name: string): boolean =>
  piece === name || means(piece, name) || means(name, piece) || (isPattern(piece) && isPattern(name));

/**
 * Whether the path, or what a pattern can mean, is one of those, lies in one, or holds one. `isName`: the path is a name on the disk, though it
 * may look like a pattern.
 */
export const touches = (path: string, others: Iterable<string>, isName = false): boolean => {
  const pieces = path.split('/');
  const deep = isName ? -1 : pieces.findIndex(piece => piece.includes('**'));
  return [...others].some(other =>
    other
      .split('/')
      .slice(0, pieces.length)
      .every((name, at) => {
        const piece = pieces[at] as string;
        return (deep !== -1 && at >= deep) || (isName ? piece === name || means(name, piece) : isPiece(piece, name));
      }),
  );
};
