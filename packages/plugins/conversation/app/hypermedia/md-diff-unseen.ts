import type { DiffBlock, DiffModel, Row } from 'durian-diff/diff';

/** A changed line of the source that the rendered view does not show as a change. */
export interface UnseenLine {
  readonly side: 'old' | 'new';
  readonly line: number;
}

/**
 * WHAT A BLOCK HOLDS THAT NO READER SEES: the addresses and titles behind links and pictures (`](dest "title")`), link definitions, comments
 * and tags with their attributes. Durian marks words by the VISIBLE text only, so these can change under a mark that is somewhere else in the
 * same block. Both sides' signatures are compared; different is "not seen".
 *
 * A block over 100,000 characters, or one where a `](` or `<!--` did not match the bounded patterns (an address of over a thousand characters), is
 * compared by its whole source: in doubt the sentence. The patterns are bounded so a hostile text of a million `<!--` is not a quadratic scan.
 */
const BIG_BLOCK = 100_000;
const HIDDEN: readonly RegExp[] = [
  /\]\([^)]{0,1024}\)/gu,
  /^ {0,3}\[[^\]\n]{1,200}\]:[^\n]{0,1024}$/gmu,
  /<!--[\s\S]{0,1024}?-->/gu,
  /<[A-Za-z/][^>]{0,1024}>/gu,
];
const countOf = (text: string, needle: string): number => text.split(needle).length - 1;

export function hiddenOf(source: string): string {
  if (source.length > BIG_BLOCK) return source;
  const found: string[] = [];
  for (const pattern of HIDDEN)
    for (const hit of source.matchAll(pattern)) found.push(hit[0].replace(/\s+/gu, ' ').trim());
  // A piece the bounded patterns did not take: compare the source itself.
  const opened = countOf(source, '](') + countOf(source, '<!--');
  const taken = found.filter(piece => piece.startsWith('](') || piece.startsWith('<!--')).length;
  if (taken < opened) return source;
  return found.sort().join('\u0000');
}

const blockOf = (model: DiffModel, id: string): DiffBlock | undefined =>
  model.blocks[id.startsWith('o') ? 'old' : 'new'][Number(id.slice(1))];

type Explained = Record<'old' | 'new', Set<number>>;

const addRange = (set: Set<number>, range: readonly [number, number] | null | undefined): void => {
  if (range === null || range === undefined) return;
  for (let line = range[0]; line <= range[1]; line += 1) set.add(line);
};

/** A table row by row: only a row added, removed, or with a marked cell and the same hidden parts on both sides explains its own line. */
function explainTable(model: DiffModel, row: Extract<Row, { op: 'changed' }>, into: Explained): void {
  const { detail } = row;
  if (detail.t !== 'table') return;
  const before = blockOf(model, row.old);
  const after = blockOf(model, row.new);
  if (before === undefined || after === undefined) return;
  const oldLines = before.src.split('\n');
  const newLines = after.src.split('\n');
  const lineAt = (block: DiffBlock, lines: readonly string[], index: number): string =>
    lines[index - block.lines[0]] ?? '';
  // The head: its cells' marks and the same hidden parts. The delimiter line (alignment) is never explained.
  if (detail.head?.some(cell => cell.old.length + cell.new.length > 0)) {
    const o = lineAt(before, oldLines, before.lines[0]);
    const n = lineAt(after, newLines, after.lines[0]);
    if (hiddenOf(o) === hiddenOf(n)) {
      into.old.add(before.lines[0]);
      into.new.add(after.lines[0]);
    }
  }
  for (const item of detail.rows) {
    const oldAt = item.old === undefined ? undefined : before.rowLines?.[item.old];
    const newAt = item.new === undefined ? undefined : after.rowLines?.[item.new];
    if (item.op === 'added' && newAt !== undefined) into.new.add(newAt);
    else if (item.op === 'removed' && oldAt !== undefined) into.old.add(oldAt);
    else if (item.op === 'changed' && oldAt !== undefined && newAt !== undefined) {
      const marked = (item.cells ?? []).some(cell => cell.old.length + cell.new.length > 0);
      if (marked && hiddenOf(lineAt(before, oldLines, oldAt)) === hiddenOf(lineAt(after, newLines, newAt))) {
        into.old.add(oldAt);
        into.new.add(newAt);
      }
    }
  }
}

/** The lines a row explains: what it draws as a change, and nothing a mark elsewhere in the block would merely cover. */
function explain(model: DiffModel, row: Row, into: Explained): void {
  switch (row.op) {
    case 'added':
    case 'removed':
    case 'moved':
      addRange(into.old, row.sourceLines.old);
      addRange(into.new, row.sourceLines.new);
      return;
    case 'same':
      return;
    case 'stacked': {
      // A part is drawn as its plain words: when the words are the same on both sides, an attribute changed and nobody sees it.
      const before = blockOf(model, row.old);
      const after = blockOf(model, row.new);
      if (before !== undefined && after !== undefined && before.text === after.text) return;
      addRange(into.old, row.sourceLines.old);
      addRange(into.new, row.sourceLines.new);
      return;
    }
    case 'changed': {
      // A change in white space alone is hidden behind a button of the view, so it is not seen.
      if (row.ws === true) return;
      const { detail } = row;
      if (detail.t === 'table') {
        explainTable(model, row, into);
        return;
      }
      if (detail.t === 'whole') {
        addRange(into.old, row.sourceLines.old);
        addRange(into.new, row.sourceLines.new);
        return;
      }
      const marked =
        detail.t === 'text' ? detail.old.length + detail.new.length > 0 : detail.lines.some(line => line.k !== ' ');
      if (!marked) return;
      // The marks are of the visible words; an address, a title or a comment that changed beside them is not under them.
      const before = blockOf(model, row.old);
      const after = blockOf(model, row.new);
      if (
        detail.t === 'text' &&
        before !== undefined &&
        after !== undefined &&
        hiddenOf(before.src) !== hiddenOf(after.src)
      )
        return;
      addRange(into.old, row.sourceLines.old);
      addRange(into.new, row.sourceLines.new);
    }
  }
}

/**
 * THE LINES THAT CHANGED BUT ARE NOT SEEN. One rule for all: every changed LINE of the ordinary line diff (`model.raw.hunks`, the Code view's
 * own) must lie in a row that EXPLAINS it (`explain`: a block on one side only, old above new with different words, a move, marked words with the same
 * hidden parts, code lines, a table row by row); each one that is not is returned, and the view says so. A blank line is not a change anyone
 * could see.
 */
export function unseenLines(model: DiffModel): readonly UnseenLine[] {
  const explained: Explained = { old: new Set(), new: new Set() };
  for (const row of model.rows) explain(model, row, explained);
  const out: UnseenLine[] = [];
  for (const hunk of model.raw.hunks) {
    for (const line of hunk.lines) {
      if (line.k === ' ' || line.text.trim() === '') continue;
      const side = line.k === '-' ? 'old' : 'new';
      const at = side === 'old' ? line.old : line.new;
      if (at === null) continue;
      if (!explained[side].has(at)) out.push({ side, line: at });
    }
  }
  return out;
}

/** The sentence for them: where the first few are, in the Code view's own numbers. */
export function unseenSentence(lines: readonly UnseenLine[]): string {
  const where = lines
    .slice(0, 5)
    .map(item => `${item.side === 'old' ? 'before' : 'after'} line ${String(item.line)}`)
    .join(', ');
  return `Something changed here that you do not see in this view (${where}${lines.length > 5 ? ', and more' : ''}). Open Code.`;
}
