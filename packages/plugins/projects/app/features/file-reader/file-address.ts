/**
 * WHERE A PROJECT FILE IS OPENED: the project's own Files tab, named in the address (`?tab=files&file=<path>&lines=12-14`), so
 * Back goes to the list and a reload keeps the file. The path is relative to the project's folder. An address whose path could
 * not be sent to the daemon (absolute, empty, a `.` or `..` part, a control character or backslash) names no file, so the tab
 * shows its list and nothing is asked.
 */
import { searchText } from '../file-finder/finder-model.ts';
import { tabHref } from '../project-page/tabs-model.ts';

export interface FileSelection {
  readonly line: number;
  readonly endLine?: number;
}

export interface FileAddress {
  readonly path: string;
  readonly selection?: FileSelection;
  /** The finder's search the file was opened from (`?find=`), carried so Back returns to that list. */
  readonly find?: string;
}

const hasUnusableCharacter = (text: string): boolean =>
  [...text].some(character => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f || character === '\\';
  });

/** Whether `path` is one the daemon's content route would take: relative, whole parts only. */
export const isFilePath = (path: string): boolean =>
  path !== '' &&
  path.length <= 4096 &&
  !path.startsWith('/') &&
  !hasUnusableCharacter(path) &&
  path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

const linesOf = (text: string | null): FileSelection | undefined => {
  const match = /^(\d{1,7})(?:-(\d{1,7}))?$/u.exec(text ?? '');
  if (match === null) return undefined;
  const line = Number(match[1]);
  const end = match[2] === undefined ? undefined : Number(match[2]);
  if (line < 1 || (end !== undefined && end < line)) return undefined;
  return end === undefined || end === line ? { line } : { line, endLine: end };
};

/** The file the address names, or `undefined` when it names none (or one that cannot be asked for). */
export const fileAddressOf = (search: string): FileAddress | undefined => {
  const params = new URLSearchParams(search);
  const path = params.get('file');
  if (path === null || !isFilePath(path)) return undefined;
  const selection = linesOf(params.get('lines'));
  const find = searchText(params.get('find') ?? '');
  return { path, ...(selection === undefined ? {} : { selection }), ...(find === '' ? {} : { find }) };
};

/** The address that opens `path` (with `selection` marked, and the finder's `find` it came from) in the project's Files tab. */
export const fileHref = (projectHref: string, path: string, selection?: FileSelection, find?: string): string => {
  const marked =
    selection === undefined
      ? ''
      : `&lines=${selection.endLine === undefined ? String(selection.line) : `${String(selection.line)}-${String(selection.endLine)}`}`;
  const from = find === undefined || find === '' ? '' : `&find=${encodeURIComponent(find)}`;
  return `${tabHref(projectHref, 'files')}&file=${encodeURIComponent(path)}${marked}${from}`;
};
