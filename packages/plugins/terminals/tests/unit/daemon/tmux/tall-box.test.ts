import { describe, it } from 'bun:test';
import should from 'should';
import { composerHolds, composerEvidence, landingEvidence } from '../../../../daemon/lib/tmux/composer.ts';
import { composerHoldsOtherText, paneHoldOf } from '../../../../daemon/lib/tmux/composer-screen.ts';
import type { DeliveryFrame } from '../../../../daemon/lib/tmux/delivery.ts';
import { composerLanding, composerState, occupiedComposer } from '../../../../daemon/lib/tmux/delivery.ts';
import { readTallBox, rowsOf, tallTailEndsPayload } from '../../../../daemon/lib/tmux/tall-box.ts';

/**
 * A message one row taller than Claude's box was typed and never sent: the box draws only its last rows and folds the
 * rest into `─── ↑ N more ───`, so the first characters the landing proof looked for were not on the screen. The visible
 * tail proves the payload only when it is the end of exactly this payload and the row count is ours.
 */
const COLUMNS = 80;
const WORDS =
  'status of the round is moved to built and the task has no live pull request linked while auto merge is not armed so merge only this exact commit when your topic grant covers it or the owner is asked'.split(
    ' ',
  );

/** A made-up message of `rows` rows at 80 columns (each line is one row; the lines are written, not wrapped). */
const message = (rows: number): readonly string[] =>
  Array.from({ length: rows }, (_, row) => {
    const words = [`part${row + 1}`, ...WORDS.slice(row % 5, (row % 5) + 11)];
    return words.join(' ');
  });

const rule = (label = ''): string => `${'─'.repeat(3)}${label === '' ? '' : ` ${label} `}`.padEnd(COLUMNS, '─');
const tall = (hidden: number, shown: readonly string[], below = ''): string =>
  [
    '✻ Churned for 7s · done 7:27 AM',
    '',
    rule(`↑ ${hidden} more`),
    ...shown.map(row => `  ${row}`),
    rule(below === '' ? '' : `↓ ${below} more`),
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
  ].join('\n');

/** The payload for `rows` lines, and the frame Claude draws for it with the first `hidden` rows folded away. */
const scene = (rows: number, hidden: number) => {
  const lines = message(rows);
  return { text: lines.join('\n'), frame: tall(hidden, lines.slice(hidden)), lines };
};
const frameOf = (visible: string): DeliveryFrame =>
  ({ alive: true, dead: false, promptReady: true, visible, cursorX: 2, cursorY: 3 }) as DeliveryFrame;

describe('rowsOf counts the rows a text takes at a width', () => {
  it('should count one row per short line', () => {
    should(rowsOf('one\ntwo\nthree', 80)).equal(3);
  });

  it('should wrap greedily at word breaks inside the margin of 4', () => {
    const word = 'a'.repeat(36);
    should(rowsOf(`${word} ${word}`, 80)).equal(1); // 36 + 1 + 36 = 73 fits 76
    should(rowsOf(`${word} ${word} ${word}`, 80)).equal(2); // 36 + 1 + 36 = 73, then 73 + 37 > 76
    should(rowsOf(`${'a'.repeat(40)} ${'b'.repeat(40)}`, 80)).equal(2); // 81 > 76
  });

  it('should cut a word longer than a row', () => {
    should(rowsOf('x'.repeat(160), 80)).equal(3); // 76 + 76 + 8
  });

  it('should count an empty line as a row', () => {
    should(rowsOf('a\n\nb', 80)).equal(3);
  });
});

describe('a box folded into "↑ N more" is read between its two rules', () => {
  it('should read the rows, the hidden count and the columns', () => {
    const { frame, lines } = scene(8, 1);
    const box = readTallBox(frame);
    should(box?.hiddenRows).equal(1);
    should(box?.shownRows).equal(7);
    should(box?.columns).equal(COLUMNS);
    should(box?.scrolledUp).equal(false);
    should(box?.text).equal(lines.slice(1).join('\n'));
  });

  it('should read nothing from a frame with no folded box', () => {
    should(readTallBox(['❯ hello', '', '─'.repeat(80)].join('\n'))).equal(undefined);
  });

  it('should read nothing from a folded top rule with no closing rule', () => {
    should(readTallBox(`${rule('↑ 1 more')}\n  some words`)).equal(undefined);
  });

  it('should read nothing from a folded box with no rows', () => {
    should(readTallBox([rule('↑ 1 more'), rule()].join('\n'))).equal(undefined);
  });

  it('should say a box with rows hidden below is scrolled up', () => {
    should(readTallBox(tall(1, message(8).slice(1), '2'))?.scrolledUp).equal(true);
  });
});

describe('the visible tail proves a payload only when it is the end of exactly that payload', () => {
  for (const [rows, hidden] of [
    [8, 1],
    [9, 2],
    [27, 20],
  ] as const) {
    it(`should prove ${rows} rows with ${hidden} hidden`, () => {
      const { frame, text } = scene(rows, hidden);
      should(tallTailEndsPayload(frame, text)).equal(true);
      should(composerLanding(frameOf(frame), text, true)).equal('chars');
    });
  }

  it('should count the tail in composerEvidence, so a before and after frame show a new landing', () => {
    const { frame, text } = scene(8, 1);
    const empty = composerEvidence('❯ \n', text);
    should(landingEvidence(empty, composerEvidence(frame, text))).equal('chars');
  });

  it('should prove nothing when a person typed words after the end', () => {
    const { lines, text } = scene(8, 1);
    const shown = [...lines.slice(1)];
    shown[shown.length - 1] = `${shown[shown.length - 1]} and more by hand`;
    should(tallTailEndsPayload(tall(1, shown), text)).equal(false);
    should(composerLanding(frameOf(tall(1, shown)), text, true)).equal(undefined);
  });

  it('should prove nothing when a person typed words in the middle of the shown part', () => {
    const { lines, text } = scene(8, 1);
    const shown = [...lines.slice(1)];
    shown.splice(3, 0, 'something somebody typed there');
    should(tallTailEndsPayload(tall(1, shown), text)).equal(false);
  });

  it("should prove nothing when the hidden words are somebody else's (one row more than ours)", () => {
    const { lines, text } = scene(8, 1);
    // "wait, " typed first pushes one more row up: ours is 8 rows, the box says 9.
    should(tallTailEndsPayload(tall(2, lines.slice(1)), text)).equal(false);
  });

  it('should prove nothing when the box counts fewer rows than ours', () => {
    const { lines, text } = scene(8, 1);
    should(tallTailEndsPayload(tall(0 + 1, lines.slice(2)), text)).equal(false);
  });

  it('should prove nothing when the box is scrolled up and shows the middle', () => {
    const { lines, text } = scene(8, 1);
    should(tallTailEndsPayload(tall(1, lines.slice(1), '2'), text)).equal(false);
  });

  it('should prove nothing from a tail shorter than 50 characters', () => {
    const text = `${'a'.repeat(300)}\nend of it`;
    should(tallTailEndsPayload(tall(2, ['end of it', 'more']), text)).equal(false);
  });

  it('should prove nothing when the shown part is the whole payload (nothing is hidden by it)', () => {
    const { lines, text } = scene(8, 0);
    should(tallTailEndsPayload(tall(0, lines), text)).equal(false);
  });

  it('should prove nothing from an older message with the same tail standing in the chat above the box', () => {
    const { lines, text } = scene(8, 1);
    const other = scene(8, 1).lines.slice(1);
    other[other.length - 1] = 'a different ending that is not the end of the payload we typed at all';
    const older = ['❯ an older message', ...lines.slice(1).map(row => `  ${row}`)].join('\n');
    const frame = `${older}\n${tall(1, other)}`;
    should(tallTailEndsPayload(frame, text)).equal(false);
  });
});

describe('a folded box is a composer that holds something', () => {
  it('should read its text as the composer state input and as occupied', () => {
    const { frame, lines } = scene(8, 1);
    should(composerState(frameOf(frame))).eql({ kind: 'input', text: lines.slice(1).join('\n') });
    should(occupiedComposer(frameOf(frame))).equal(lines.slice(1).join('\n'));
  });

  it('should not hold other text when it is the end of our payload', () => {
    const { frame, text } = scene(8, 1);
    should(composerHoldsOtherText(frame, { x: 2, y: 3 }, text)).equal(false);
  });

  it('should hold other text when a person typed after our words', () => {
    const { lines, text } = scene(8, 1);
    const shown = [...lines.slice(1)];
    shown[shown.length - 1] = `${shown[shown.length - 1]} typed by hand`;
    should(composerHoldsOtherText(tall(1, shown), { x: 2, y: 3 }, text)).equal(true);
  });

  it('should hold other text when the hidden rows are not ours', () => {
    const { lines, text } = scene(8, 1);
    should(composerHoldsOtherText(tall(2, lines.slice(1)), { x: 2, y: 3 }, text)).equal(true);
  });
});

describe('after Enter, a text that stands only in the chat above the box is not held', () => {
  it('should not read the chat copy as the composer holding it (empty box under it)', () => {
    const { lines, text } = scene(8, 1);
    const frame = [
      '❯ ' + lines[0],
      ...lines.slice(1).map(row => `  ${row}`),
      '',
      '─'.repeat(COLUMNS),
      '❯ ',
      '─'.repeat(COLUMNS),
      '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
    ].join('\n');
    should(readTallBox(frame)).equal(undefined);
    should(tallTailEndsPayload(frame, text)).equal(false);
    // composerEvidence counts the first 50 characters anywhere in the frame, as it always did: the chat copy is read by
    // the folded-box reading must simply not take it for the box (asserted above).
  });

  it('should hold while the box still shows the end of the payload', () => {
    const { frame, text } = scene(8, 1);
    should(composerHolds(frame, text, 'chars')).equal(true);
    should(paneHoldOf(frame, { x: 2, y: 3 }, text, true)).equal('composer');
  });

  it("should not hold when the box shows somebody else's words", () => {
    const { text } = scene(8, 1);
    const other = tall(
      1,
      message(8)
        .slice(1)
        .map(row => row.replace('part', 'else')),
    );
    should(composerHolds(other, text, 'chars')).equal(false);
  });
});
