import type { DiffModel, Row } from 'durian-diff/diff';

/** A changed line of the source that the rendered view does not show as a change. */
export interface UnseenLine {
  readonly side: 'old' | 'new';
  readonly line: number;
}

/** Whether a row draws its change as something a reader SEES: a block on one side only, old above new, a move, or marked words. */
function showsChange(row: Row): boolean {
  switch (row.op) {
    case 'added':
    case 'removed':
    case 'stacked':
    case 'moved':
      return true;
    case 'same':
      return false;
    case 'changed': {
      // A change in white space alone is hidden behind a button of the view, so it is not seen.
      if (row.ws === true) return false;
      const { detail } = row;
      switch (detail.t) {
        case 'text':
          return detail.old.length + detail.new.length > 0;
        case 'code':
          return detail.lines.some(line => line.k !== ' ');
        case 'table':
          return (
            (detail.head ?? []).some(cell => cell.old.length + cell.new.length > 0) ||
            detail.rows.some(
              item =>
                item.op === 'added' ||
                item.op === 'removed' ||
                (item.op === 'changed' && (item.cells ?? []).some(cell => cell.old.length + cell.new.length > 0)),
            )
          );
        default:
          // The whole old block, then the whole new one.
          return true;
      }
    }
  }
}

const covers = (range: readonly [number, number] | null | undefined, line: number): boolean =>
  range !== null && range !== undefined && line >= range[0] && line <= range[1];

/**
 * THE LINES THAT CHANGED BUT ARE NOT SEEN. Durian marks words by the VISIBLE text, so a changed address behind the same words, a comment, a
 * link definition, an attribute of a part or a change in white space leaves a block that stands as changed (or no block at all) with nothing
 * marked in it. The rule is one for all: every changed LINE of the ordinary line diff (`model.raw.hunks`, the Code view's own) must lie in a
 * row that shows a change; each one that does not is returned, and the view says so. A blank line is not a change anyone could see.
 */
export function unseenLines(model: DiffModel): readonly UnseenLine[] {
  const seen: Record<'old' | 'new', Array<readonly [number, number]>> = { old: [], new: [] };
  for (const row of model.rows) {
    if (!showsChange(row)) continue;
    if (row.sourceLines.old !== null) seen.old.push(row.sourceLines.old);
    if (row.sourceLines.new !== null) seen.new.push(row.sourceLines.new);
  }
  const out: UnseenLine[] = [];
  for (const hunk of model.raw.hunks) {
    for (const line of hunk.lines) {
      if (line.k === ' ' || line.text.trim() === '') continue;
      const side = line.k === '-' ? 'old' : 'new';
      const at = side === 'old' ? line.old : line.new;
      if (at === null) continue;
      if (!seen[side].some(range => covers(range, at))) out.push({ side, line: at });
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
