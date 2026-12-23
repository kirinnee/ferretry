import { isOpenablePath } from '@ferretry/core-ferrets/contract';

/**
 * A LINK INSIDE A FILE THAT NAMES ANOTHER FILE (`./other.md`, `../x.ts#L10`, `other.md#heading`): where it points, read from
 * the folder of the file it stands in. Pure. It is only a CANDIDATE: whether the file exists, and may be read, is proved by
 * the same folder listing as any `@file` (`reference-proof.tsx`), so nothing here is a claim.
 *
 * It stays inside the project by construction: a link that climbs above the project's top, is absolute, has a scheme, or
 * carries a backslash or control character names nothing. A fragment `#L10` or `#L10-L20` (the form a code host writes)
 * marks lines; any other fragment is a heading, which the file is opened and scrolled to once it is drawn.
 */
export interface FileLinkTarget {
  /** Project-relative, every segment openable. */
  readonly path: string;
  readonly line?: number;
  readonly endLine?: number;
  /** Any other fragment (`other.md#heading`): the heading to scroll to, as written (a slug). */
  readonly heading?: string;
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

/** The heading a fragment names: percent-decoded, trimmed, bounded; `undefined` for nothing usable. */
const headingOf = (fragment: string): string | undefined => {
  let text = fragment;
  try {
    text = decodeURIComponent(fragment);
  } catch {
    // Written with a stray percent sign: the slug is read as it stands.
  }
  text = text.trim();
  return text === '' || text.length > 200 ? undefined : text;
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
  if (line === undefined || line < 1) {
    // `#L0` and the like are no heading; any other fragment is one, read as the slug it was written as.
    const heading = fragment === '' || LINES.test(fragment) ? undefined : headingOf(fragment);
    return heading === undefined ? { path } : { path, heading };
  }
  const end = lines?.[2] === undefined ? undefined : Number(lines[2]);
  return { path, line, ...(end === undefined || end < line ? {} : { endLine: end }) };
};

/** The longest target worth reading (the URL policy refuses longer), and how many distinct files one text may ask about. */
const MAX_TARGET = 2048;
const MAX_CANDIDATES = 100;
const ENTITY: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'" };

/** A target as the reader sees it: a backslash escape and the basic character references undone. */
const unwritten = (target: string): string =>
  target
    .replace(/\\([!-/:-@[-`{-~])/gu, '$1')
    .replace(/&(amp|lt|gt|quot|#39|#x27);/gu, (_, name: string) => ENTITY[name] ?? '');

/** A target this short is read again from inside, for a link it may hold; a longer one is passed over, so the scan stays linear. */
const INSIDE_MAX = 256;

/** The targets of `](...)`: `<...>` to its `>`, else up to a space or the `)` that closes it (nested pairs and escapes allowed). A short target (256 characters or fewer) is read once more from inside, for a link it may hold; every other span is passed once, so the work stays linear. */
function inlineTargets(text: string): string[] {
  const found: string[] = [];
  let from = 0;
  for (;;) {
    const opener = text.indexOf('](', from);
    if (opener === -1) return found;
    // An opener written with an odd run of backslashes before it (`\](`) is the words `](`, not a link: what follows it is read afresh.
    let slashes = 0;
    while (text[opener - 1 - slashes] === '\\') slashes += 1;
    if (slashes % 2 === 1) {
      from = opener + 2;
      continue;
    }
    let start = opener + 2;
    from = start;
    while (text[start] === ' ' || text[start] === '\t') start += 1;
    const limit = Math.min(text.length, start + MAX_TARGET + 2);
    if (text[start] === '<') {
      let close = start + 1;
      for (; close < limit; close += 1) {
        if (text[close] === '\n') break;
        if (text[close] === '>') {
          found.push(text.slice(start + 1, close));
          break;
        }
      }
      // The next opener is looked for AFTER what was just read, so a text of nothing but openers is scanned once, not 2,050 times each;
      // inside a SHORT target too (`]([a](b.md))`: the first `](` was only words), a bounded rescan of at most INSIDE_MAX characters.
      from = close - start <= INSIDE_MAX ? start + 1 : close;
      continue;
    }
    let depth = 0;
    let end = start;
    for (; end < limit; end += 1) {
      const char = text[end];
      if (char === '\\') end += 1;
      else if (char === ' ' || char === '\t' || char === '\n') break;
      else if (char === '(') depth += 1;
      else if (char === ')' && depth-- === 0) break;
    }
    if (end > start) found.push(text.slice(start, end));
    from = end - start <= INSIDE_MAX ? start + 1 : Math.max(from, end);
  }
}

/** A definition line `[label]: target` (also inside a quote or a list's indent): one bounded match per line, never across lines. */
const DEFINITION = /^[ \t>*+.\d-]{0,12}\[[^\]\n]{1,999}\]:[ \t]*(?:<([^>\n]{1,2048})>|(\S{1,2048}))/u;
function definitionTargets(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes(']:')) continue;
    const match = DEFINITION.exec(line);
    const target = match?.[1] ?? match?.[2];
    if (target !== undefined) found.push(target);
  }
  return found;
}

/**
 * The files the links of `text` (a file written in Markdown) may point at: one candidate per written target, found by a
 * plain scan of `](target)` and `[x]: target`, at most {@link MAX_CANDIDATES} files (each distinct folder is one listing). A
 * candidate is only listed, never trusted, and a link whose file is not among them is left as its words, never called missing.
 */
export const fileLinkCandidates = (fromFile: string, text: string): readonly string[] => {
  const paths = new Set<string>();
  for (const written of [...inlineTargets(text), ...definitionTargets(text)]) {
    if (paths.size >= MAX_CANDIDATES) break;
    const target = relativeFileLink(fromFile, unwritten(written));
    if (target !== null) paths.add(target.path);
  }
  return [...paths];
};
