/**
 * THE TYPES OF `durian-markdown/diff` AS WE USE THEM (the diff of `durian-markdown`, `packages/app/scripts/vite-durian-diff.ts`), mapped in by the root
 * `tsconfig.json` (`paths`) exactly as `./durian-markdown.d.ts` is, and for the same reason: the package's `types` entry is its
 * TypeScript SOURCE, written without `noUncheckedIndexedAccess`, which this workspace's compiler would read as OURS and reject
 * (measured at this release: errors from `src/core/align.ts` on the first import). This declaration stands in for that source for the type
 * checker only; the bundler still builds the real source. Every shape is copied from `src/diff/model.ts` and `src/core/textdiff.ts` of
 * the pinned commit, no index signature and nothing loose; what we never read (the parsed documents, the highlight of a code line) is opaque.
 */

import type { ParseOptions } from 'durian-markdown';

export type Side = 'old' | 'new';
/** Source lines, 1-based, both ends included. */
export type LineRange = [number, number];
/** A word mark: [from, to) offsets into the plain text of the block. */
export type Mark = [number, number];

export type BlockKind =
  | 'frontmatter'
  | 'heading'
  | 'paragraph'
  | 'item'
  | 'quote'
  | 'callout'
  | 'code'
  | 'table'
  | 'html'
  | 'rule'
  | 'part'
  | 'toc'
  | 'error'
  | 'markdown';

export interface DiffBlock {
  id: string;
  side: Side;
  kind: BlockKind;
  name: string | null;
  lines: LineRange;
  src: string;
  hash: string;
  wsHash: string;
  /** The plain rendered text: what similarity is measured on and what marks index. */
  text: string;
  section: string[];
  /** The block's place in its side's parsed document (opaque here). */
  at: unknown;
  list?: { key: string; ordered: boolean; index: number; start: number | null };
  /** Kind "table": the source line of each body row (`rowLines[i]` is on the line of row i). */
  rowLines?: number[];
}

export interface DLine {
  k: ' ' | '+' | '-';
  text: string;
  old: number | null;
  new: number | null;
  marks?: [number, number][];
}
export interface Hunk {
  oldStart: number;
  oldLen: number;
  newStart: number;
  newLen: number;
  head: string;
  lines: DLine[];
}

export interface TableRow {
  op: 'same' | 'changed' | 'added' | 'removed';
  old?: number;
  new?: number;
  cells?: { old: Mark[]; new: Mark[] }[];
}

export type Detail =
  | { t: 'text'; old: Mark[]; new: Mark[] }
  | { t: 'code'; lines: DLine[]; base: { old: number; new: number } }
  | { t: 'table'; head: { old: Mark[]; new: Mark[] }[] | null; rows: TableRow[] }
  | { t: 'whole'; why: 'cap' | 'table-shape' };

export interface SourceLines {
  old: LineRange | null;
  new: LineRange | null;
}

export type RowBody =
  | { id: string; op: 'same'; old: string; new: string; ws?: true }
  | { id: string; op: 'changed'; old: string; new: string; detail: Detail; score: number; ws?: true }
  | { id: string; op: 'moved'; at: Side; old: string; new: string; to: string }
  | { id: string; op: 'stacked'; old: string; new: string }
  | { id: string; op: 'added'; new: string }
  | { id: string; op: 'removed'; old: string };
export type Row = RowBody & { sourceLines: SourceLines };

export interface DiffStats {
  same: number;
  changed: number;
  moved: number;
  stacked: number;
  added: number;
  removed: number;
  ws: number;
}

export interface DiffModel {
  diff: 1;
  raw: { hunks: Hunk[]; adds: number; dels: number; capped?: string };
  /** Both sides parsed (opaque here). */
  docs: { old: unknown; new: unknown };
  blocks: { old: DiffBlock[]; new: DiffBlock[] };
  rows: Row[];
  stats: DiffStats;
  capped?: string;
}

export interface DiffOptions {
  context?: number;
  limits?: 'trusted' | 'untrusted';
  parse?: {
    /** The caps each side is read under. Given here they stand INSTEAD of the ones `limits: 'untrusted'` would set for the parse. */
    limits?: ParseOptions['limits'];
    /** The door every link and picture address passes at the parse. */
    urlPolicy?: (url: string, kind: 'link' | 'image') => string | null;
    /** The prefix of the ids the parse makes: "<idPrefix>o-" and "<idPrefix>n-" (default "dh-"). */
    idPrefix?: string;
  };
  similarity?: number;
}

export function diffDocuments(oldSrc: string, newSrc: string, opts?: DiffOptions): DiffModel;
