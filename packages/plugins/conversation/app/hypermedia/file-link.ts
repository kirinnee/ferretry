import { isOpenablePath } from '@ferretry/core-ferrets/contract';

/**
 * A LINK INSIDE A FILE THAT NAMES ANOTHER FILE (`./other.md`, `../x.ts#L10`, `other.md#heading`): where it points, read from
 * the folder of the file it stands in. Pure. It is only a CANDIDATE: whether the file exists, and may be read, is proved by
 * the same folder listing as any `@file` (`reference-proof.tsx`), so nothing here is a claim.
 *
 * It stays inside the project by construction: a link that climbs above the project's top, is absolute, has a scheme, or
 * carries a backslash or control character names nothing. A fragment `#L10` or `#L10-L20` (the form a code host writes)
 * marks lines; any other fragment (a heading) opens the file and is not followed further.
 */
export interface FileLinkTarget {
  /** Project-relative, every segment openable. */
  readonly path: string;
  readonly line?: number;
  readonly endLine?: number;
}

const SCHEME = /^[a-z][a-z\d+.-]*:/iu;
const LINES = /^L(\d{1,9})(?:-L?(\d{1,9}))?$/u;
/** The `fileKey` a file's text is drawn under (`files-views.tsx`): `file:<path>`, then `:masked` for a masked copy. */
const FILE_KEY = /^file:(.+?)(?::masked)?$/u;

/** The path a file's `fileKey` names, or `null` for no key (a message, a task) or one that is not a file's. */
export const fileKeyPath = (fileKey: string | undefined): string | null => {
  const named = fileKey === undefined ? null : FILE_KEY.exec(fileKey)?.[1];
  return named !== undefined && named !== null && isOpenablePath(named) ? named : null;
};

/** What the link `href`, written in the file `fromFile`, points at; `null` when it is not a link to a file of the project. */
export const relativeFileLink = (fromFile: string, href: string): FileLinkTarget | null => {
  const written = href.trim();
  if (written === '' || written.length > 2048 || SCHEME.test(written) || /^[/\\#?]/u.test(written)) return null;
  const hashAt = written.indexOf('#');
  const fragment = hashAt === -1 ? '' : written.slice(hashAt + 1);
  const beforeFragment = hashAt === -1 ? written : written.slice(0, hashAt);
  const target = beforeFragment.split('?')[0] ?? '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return null;
  }
  if (decoded === '' || decoded.includes('\\')) return null;
  const stack = fromFile.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (part === '.') continue;
    if (part === '..') {
      if (stack.pop() === undefined) return null;
      continue;
    }
    stack.push(part);
  }
  const path = stack.join('/');
  if (!isOpenablePath(path)) return null;
  const lines = LINES.exec(fragment);
  const line = lines?.[1] === undefined ? undefined : Number(lines[1]);
  if (line === undefined || line < 1) return { path };
  const end = lines?.[2] === undefined ? undefined : Number(lines[2]);
  return { path, line, ...(end === undefined || end < line ? {} : { endLine: end }) };
};

const INLINE_TARGET = /\]\(\s*<?([^)\s>]+)/gu;
const DEFINITION_TARGET = /^ {0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gmu;

/**
 * The files the links of `text` (a file written in Markdown) may point at: one candidate per written target, found by
 * a plain scan of `](target)` and `[x]: target`. Over-finding is harmless (a candidate is only listed, never trusted), and
 * under-finding only leaves a link as text.
 */
export const fileLinkCandidates = (fromFile: string, text: string): readonly string[] => {
  const paths = new Set<string>();
  for (const pattern of [INLINE_TARGET, DEFINITION_TARGET])
    for (const match of text.matchAll(pattern)) {
      const target = match[1] === undefined ? null : relativeFileLink(fromFile, match[1]);
      if (target !== null) paths.add(target.path);
    }
  return [...paths];
};
