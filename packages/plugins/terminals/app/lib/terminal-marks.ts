/**
 * WHAT IS MARKED IN A TERMINAL, for a quote: its words and where they stand on the page. The emulator draws its own screen and keeps its own
 * selection, in cells of its buffer.
 *
 * WHAT THE TERMINAL HIDES STAYS HIDDEN: a program can print cells that show nothing (SGR 8, "conceal", or words in the colour of their own
 * ground), and the emulator's own `getSelection` hands their characters over all the same. They are left out here.
 */
import type { MarkedPlace } from '@ferretry/app';
import type { IBufferCell, Terminal } from '@xterm/xterm';

export type MarkableTerminal = Pick<Terminal, 'cols' | 'rows' | 'buffer' | 'getSelection' | 'getSelectionPosition'>;

interface MarkedRow {
  readonly row: number;
  readonly from: number;
  readonly to: number;
}

/** The marked cells, row by row (buffer rows, `to` exclusive). The emulator counts from 0. */
const markedRows = (terminal: MarkableTerminal): readonly MarkedRow[] => {
  const at = terminal.getSelectionPosition();
  if (at === undefined) return [];
  const rows: MarkedRow[] = [];
  for (let row = at.start.y; row <= at.end.y; row += 1) {
    const from = row === at.start.y ? at.start.x : 0;
    const to = row === at.end.y ? at.end.x : terminal.cols;
    if (to > from) rows.push({ row, from, to });
  }
  return rows;
};

/** A cell whose character is not seen. A bold one of the first eight colours is drawn in the bright one, so it is seen on the plain one. */
const drawsNothing = (cell: IBufferCell): boolean =>
  cell.isInvisible() !== 0 ||
  (!cell.isFgDefault() &&
    cell.getFgColorMode() === cell.getBgColorMode() &&
    cell.getFgColor() === cell.getBgColor() &&
    !(cell.isBold() !== 0 && cell.isFgPalette() && cell.getFgColor() < 8));

export const markedText = (terminal: MarkableTerminal): string => {
  let hidden = false;
  let text = '';
  for (const { row, from, to } of markedRows(terminal)) {
    const line = terminal.buffer.active.getLine(row);
    if (line === undefined) continue;
    let words = '';
    for (let column = from; column < to; column += 1) {
      const cell = line.getCell(column);
      // The second half of a wide character is a cell of its own, with nothing in it.
      if (cell === undefined || cell.getWidth() === 0) continue;
      if (drawsNothing(cell)) hidden = true;
      else words += cell.getChars() || ' ';
    }
    text += `${text === '' || line.isWrapped ? '' : '\n'}${words.trimEnd()}`;
  }
  // With nothing hidden the emulator's own answer is the exact one (it knows a column mark from a line mark).
  return hidden ? text : terminal.getSelection();
};

/** Where the marks stand: the first and the last marked row that is on the screen now. */
export const markedPlace = (host: HTMLElement, terminal: MarkableTerminal): MarkedPlace => ({
  commonAncestorContainer: host,
  getClientRects: () => {
    const screen = (host.querySelector('.xterm-screen') ?? host).getBoundingClientRect();
    const top = terminal.buffer.active.viewportY;
    const shown = markedRows(terminal).filter(({ row }) => row >= top && row < top + terminal.rows);
    const width = screen.width / terminal.cols;
    const height = screen.height / terminal.rows;
    return shown.map(({ row, from, to }) => ({
      left: screen.left + from * width,
      right: screen.left + to * width,
      top: screen.top + (row - top) * height,
      bottom: screen.top + (row - top + 1) * height,
    }));
  },
});
