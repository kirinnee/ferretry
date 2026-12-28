import type { DiffHunk, DiffLine as HunkLine } from '@ferretry/app/diff';
import { isOpenableName } from '../../../contract/file-reference.ts';
import type { FsEntry } from './wire.ts';

type StatusTone = 'ok' | 'warn' | 'err' | 'accent' | 'neutral';
export interface StatusChip {
  code: string;
  label: string;
  tone: StatusTone;
  detail?: string;
}

export const normalizeRel = (input: string | null | undefined): string => {
  if (!input) return '';
  const out: string[] = [];
  for (const part of String(input).split(/[/\\]/)) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
};
export const joinRel = (dir: string, name: string): string =>
  normalizeRel(`${normalizeRel(dir)}${dir && name ? '/' : ''}${name ?? ''}`);

export const UNOPENABLE_NAME_REASON =
  'name cannot be opened by this viewer — it uses a character the daemon’s path grammar refuses';
export const entryRefusal = (entry: FsEntry): string | null => {
  if (entry.denied) return 'not served — denylisted (secrets policy)';
  if (!isOpenableName(entry.name)) return UNOPENABLE_NAME_REASON;
  if (entry.escapes) return 'symlink leaves this ferret’s folder — not served';
  if (entry.type === 'symlink') return 'symlink — listed only, not served';
  // A Markdown FILE that Git ignores opens (read only, with the note); an ignored folder or any other ignored file does not.
  if (entry.ignored && !(entry.type === 'file' && isMarkdownPath(entry.name)))
    return 'gitignored — content is not served';
  return null;
};
export const sortFsEntries = (entries: readonly FsEntry[] | undefined | null): FsEntry[] =>
  [...(entries ?? [])].sort(
    (a, b) =>
      (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
export const parentRel = (rel: string): string => {
  const norm = normalizeRel(rel);
  return norm.slice(0, Math.max(0, norm.lastIndexOf('/')));
};
export const baseName = (rel: string): string => {
  const norm = normalizeRel(rel);
  return norm.slice(norm.lastIndexOf('/') + 1);
};
export interface Crumb {
  label: string;
  path: string;
}
export const crumbs = (rel: string, rootLabel = 'root'): Crumb[] => {
  const result: Crumb[] = [{ label: rootLabel, path: '' }];
  let path = '';
  for (const segment of normalizeRel(rel).split('/'))
    if (segment) {
      path = path ? `${path}/${segment}` : segment;
      result.push({ label: segment, path });
    }
  return result;
};
export const isMarkdownPath = (rel: string): boolean =>
  ['md', 'mdx', 'markdown'].includes((baseName(rel).split('.').pop() ?? '').toLowerCase());

/**
 * A MASKED FILE'S TEXT, MADE SAFE TO READ AS MARKDOWN. The daemon masks positionally: a private value becomes a run of `*`
 * (at least 8 long, a value shorter is never masked), so read as Markdown that run is a rule, an emphasis, or the middle of
 * a link's words. Every run of 4 or more stars becomes U+2217 (a star that means nothing to any Markdown reader and looks the
 * same), so a mask is only ever a mask. Ordinary emphasis (`*`, `**`, `***`) is left alone. Only the rendered view reads this;
 * the source view shows what the daemon sent.
 */
export const inertMasks = (text: string): string => text.replace(/\*{4,}/gu, run => '\u2217'.repeat(run.length));

const words: Record<string, StatusChip> = {
  modified: { code: 'M', label: 'Modified', tone: 'warn' },
  added: { code: 'A', label: 'Added', tone: 'ok' },
  new: { code: 'A', label: 'Added', tone: 'ok' },
  deleted: { code: 'D', label: 'Deleted', tone: 'err' },
  removed: { code: 'D', label: 'Deleted', tone: 'err' },
  renamed: { code: 'R', label: 'Renamed', tone: 'accent' },
  copied: { code: 'C', label: 'Copied', tone: 'accent' },
  untracked: { code: '?', label: 'Untracked', tone: 'accent' },
  ignored: { code: '!', label: 'Ignored', tone: 'neutral' },
  conflicted: { code: 'U', label: 'Conflicted', tone: 'err' },
  unmerged: { code: 'U', label: 'Conflicted', tone: 'err' },
  typechange: { code: 'T', label: 'Type changed', tone: 'warn' },
};
const letters: Record<string, { label: string; tone: StatusTone }> = {
  M: { label: 'Modified', tone: 'warn' },
  A: { label: 'Added', tone: 'ok' },
  D: { label: 'Deleted', tone: 'err' },
  R: { label: 'Renamed', tone: 'accent' },
  C: { label: 'Copied', tone: 'accent' },
  T: { label: 'Type changed', tone: 'warn' },
  U: { label: 'Conflicted', tone: 'err' },
};
export const statusChip = (raw: string | undefined | null): StatusChip => {
  const value = (raw ?? '').trim();
  if (!value) return { code: '•', label: 'Changed', tone: 'neutral' };
  const word = words[value.toLowerCase()];
  if (word) return word;
  const original = raw ?? '';
  const xy = original.length >= 2 ? original.slice(0, 2) : value.padEnd(2, ' ');
  const x = xy.charAt(0);
  const y = xy.charAt(1);
  if (xy === '??') return { code: '?', label: 'Untracked', tone: 'accent' };
  if (xy === '!!') return { code: '!', label: 'Ignored', tone: 'neutral' };
  if (x === 'U' || y === 'U' || xy === 'AA' || xy === 'DD')
    return { code: 'U', label: 'Conflicted', tone: 'err', detail: 'unmerged' };
  const staged = x !== ' ' && x !== '?',
    unstaged = y !== ' ' && y !== '?',
    primary = letters[unstaged ? y : x] ?? letters[x];
  const detail = staged && unstaged ? 'staged and unstaged' : staged ? 'staged' : unstaged ? 'unstaged' : undefined;
  return primary
    ? { code: unstaged ? y : x, label: primary.label, tone: primary.tone, ...(detail ? { detail } : {}) }
    : { code: value.replace(/\s+/g, '') || '•', label: 'Changed', tone: 'neutral', ...(detail ? { detail } : {}) };
};

type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'ctx' | 'nonl';
export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  oldNo?: number;
  newNo?: number;
}
export interface ParsedDiff {
  lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
  total: number;
  binary: boolean;
}
/** As many as a pull request's file (`MAX_PATCH_LINES`): only a window of them is ever drawn. */
const MAX_DIFF_LINES = 20_000;
const metaPrefixes = [
  'diff --git',
  'diff --no-index',
  'index ',
  'old mode',
  'new mode',
  'new file mode',
  'deleted file mode',
  'similarity index',
  'dissimilarity index',
  'rename from',
  'rename to',
  'copy from',
  'copy to',
  'GIT binary patch',
];
export const parseUnifiedDiff = (text: string, maxLines = MAX_DIFF_LINES): ParsedDiff => {
  const raw = text.replace(/\n$/, '') ? text.replace(/\n$/, '').split('\n') : [];
  const lines: DiffLine[] = [];
  let added = 0,
    removed = 0,
    binary = false,
    oldNo = 0,
    newNo = 0,
    inHunk = false,
    oldLeft = 0,
    newLeft = 0;
  for (const value of raw) {
    let line: DiffLine;
    if (value.startsWith('@@')) {
      const match = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(value);
      oldNo = match ? Number(match[1]) : 0;
      newNo = match ? Number(match[3]) : 0;
      oldLeft = match ? (match[2] === undefined ? 1 : Number(match[2])) : Infinity;
      newLeft = match ? (match[4] === undefined ? 1 : Number(match[4])) : Infinity;
      inHunk = true;
      line = { kind: 'hunk', text: value };
    } else if (metaPrefixes.some(prefix => value.startsWith(prefix))) {
      if (value.startsWith('diff ')) inHunk = false;
      if (value.startsWith('GIT binary patch')) binary = true;
      line = { kind: 'meta', text: value };
    } else if (!inHunk && (value.startsWith('---') || value.startsWith('+++'))) line = { kind: 'meta', text: value };
    else if (value.startsWith('Binary file')) {
      binary = true;
      line = { kind: 'meta', text: value };
    } else if (value.startsWith('\\')) line = { kind: 'nonl', text: value };
    else if (value.startsWith('+')) {
      added++;
      newLeft--;
      line = { kind: 'add', text: value.slice(1), ...(newNo ? { newNo } : {}) };
      if (newNo) newNo++;
    } else if (value.startsWith('-')) {
      removed++;
      oldLeft--;
      line = { kind: 'del', text: value.slice(1), ...(oldNo ? { oldNo } : {}) };
      if (oldNo) oldNo++;
    } else {
      oldLeft--;
      newLeft--;
      line = {
        kind: 'ctx',
        text: value.startsWith(' ') ? value.slice(1) : value,
        ...(oldNo ? { oldNo } : {}),
        ...(newNo ? { newNo } : {}),
      };
      if (oldNo) oldNo++;
      if (newNo) newNo++;
    }
    if (inHunk && oldLeft <= 0 && newLeft <= 0) inHunk = false;
    lines.push(line);
  }
  return {
    lines: lines.length > maxLines ? lines.slice(0, maxLines) : lines,
    added,
    removed,
    truncated: lines.length > maxLines,
    total: lines.length,
    binary,
  };
};
const plumbingMeta = /^(?:diff --git |diff --no-index |index [0-9a-f]{4,}|--- |\+\+\+ )/;
export const isPlumbingMeta = (line: DiffLine): boolean => line.kind === 'meta' && plumbingMeta.test(line.text);
export const renderableDiffLines = (parsed: ParsedDiff): DiffLine[] =>
  parsed.lines.filter(line => !isPlumbingMeta(line));
/**
 * What the app's one diff view draws (`DiffLines`): the hunks, and the headers that say something about the file (a new mode, a rename).
 * A header Git wrote in another form (a merge with two parents) still begins a hunk, its lines without numbers.
 */
export const diffHunks = (
  parsed: ParsedDiff,
): { readonly notes: readonly string[]; readonly hunks: readonly DiffHunk[] } => {
  const notes: string[] = [];
  const hunks: { -readonly [K in keyof DiffHunk]: K extends 'lines' ? HunkLine[] : DiffHunk[K] }[] = [];
  for (const line of renderableDiffLines(parsed)) {
    const hunk = hunks[hunks.length - 1];
    if (line.kind === 'meta') notes.push(line.text);
    else if (line.kind === 'hunk') {
      const at = /^@@+ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line.text);
      hunks.push({
        header: line.text,
        oldStart: Number(at?.[1] ?? 0),
        oldCount: Number(at?.[2] ?? 1),
        newStart: Number(at?.[3] ?? 0),
        newCount: Number(at?.[4] ?? 1),
        lines: [],
      });
    } else if (hunk === undefined) notes.push(line.text);
    else if (line.kind === 'nonl') {
      const last = hunk.lines.pop();
      if (last !== undefined) hunk.lines.push({ ...last, noNewline: true });
    } else
      hunk.lines.push({
        kind: line.kind === 'ctx' ? 'context' : line.kind,
        text: line.text,
        ...(line.oldNo === undefined ? {} : { oldLine: line.oldNo }),
        ...(line.newNo === undefined ? {} : { newLine: line.newNo }),
      });
  }
  return { notes, hunks };
};
export const formatBytes = (size: number | undefined | null): string => {
  if (size == null || !Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = size / 1024,
    unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
};
