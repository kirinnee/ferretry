import { describe, expect, test } from 'bun:test';
import { type MarkableTerminal, markedPlace, markedText } from '../../../app/lib/terminal-marks.ts';

/** WHAT IS MARKED IN A TERMINAL: the words without what the terminal hides, and the rows on the screen they stand on. */

/** `~` in a line stands for a character the terminal hides (SGR 8), `_` for one in the colour of its ground, `B` for a bold one of that kind (drawn bright), `W` for one two cells wide. */
const terminal = (
  lines: readonly { readonly text: string; readonly wrapped?: true }[],
  at: { start: { x: number; y: number }; end: { x: number; y: number } } | undefined,
  viewportY = 0,
): MarkableTerminal =>
  ({
    cols: 10,
    rows: 3,
    getSelection: () => 'the emulator’s own words',
    getSelectionPosition: () => at,
    buffer: {
      active: {
        viewportY,
        getLine: (row: number) => {
          const line = lines[row];
          if (line === undefined) return undefined;
          const cells = [...line.text].flatMap(char => (char === 'W' ? ['W', ''] : [char]));
          return {
            isWrapped: line.wrapped === true,
            getCell: (column: number) => ({
              getChars: () => cells[column] ?? '',
              getWidth: () => (cells[column] === '' ? 0 : cells[column] === 'W' ? 2 : 1),
              isInvisible: () => (cells[column] === '~' ? 1 : 0),
              isBold: () => (cells[column] === 'B' ? 1 : 0),
              isFgDefault: () => cells[column] !== '_' && cells[column] !== 'B',
              isFgPalette: () => cells[column] === '_' || cells[column] === 'B',
              getFgColorMode: () => 16,
              getBgColorMode: () => 16,
              getFgColor: () => 1,
              getBgColor: () => 1,
            }),
          };
        },
      },
    },
  }) as unknown as MarkableTerminal;

describe('the words', () => {
  test('with nothing hidden they are the emulator’s own answer', () => {
    expect(markedText(terminal([{ text: 'plain' }], { start: { x: 0, y: 0 }, end: { x: 5, y: 0 } }))).toBe(
      'the emulator’s own words',
    );
  });

  test('hidden cells are left out, a wrapped line stays one line, and a wide character is one', () => {
    const lines = [{ text: 'key: ~~~~~' }, { text: '~~ok', wrapped: true as const }, { text: 'W done' }];
    expect(markedText(terminal(lines, { start: { x: 0, y: 0 }, end: { x: 7, y: 2 } }))).toBe('key:ok\nW done');
    expect(markedText(terminal(lines, { start: { x: 5, y: 0 }, end: { x: 10, y: 0 } }))).toBe('');
  });

  test('words in the colour of their own ground are left out, but not where bold draws them bright', () => {
    expect(markedText(terminal([{ text: 'a__B b' }], { start: { x: 0, y: 0 }, end: { x: 6, y: 0 } }))).toBe('aB b');
  });

  test('nothing marked, and a row the buffer no longer holds', () => {
    expect(markedText(terminal([], { start: { x: 0, y: 4 }, end: { x: 2, y: 4 } }))).toBe('the emulator’s own words');
    expect(markedPlace(document.createElement('div'), terminal([], undefined)).getClientRects().length).toBe(0);
  });
});

describe('the place', () => {
  const host = (): HTMLElement => {
    const node = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    screen.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 60 }) as DOMRect;
    node.append(screen);
    return node;
  };
  const at = { start: { x: 2, y: 4 }, end: { x: 5, y: 6 } };

  test('one box a marked row, in cells of the screen', () => {
    expect(Array.from(markedPlace(host(), terminal([], at, 4)).getClientRects())).toEqual([
      { left: 140, right: 300, top: 50, bottom: 70 },
      { left: 100, right: 300, top: 70, bottom: 90 },
      { left: 100, right: 200, top: 90, bottom: 110 },
    ]);
  });

  test('rows scrolled out of sight stand nowhere', () => {
    expect(markedPlace(host(), terminal([], at, 6)).getClientRects().length).toBe(1);
    expect(markedPlace(host(), terminal([], at, 9)).getClientRects().length).toBe(0);
    expect(markedPlace(host(), terminal([], at, 0)).getClientRects().length).toBe(0);
  });
});
