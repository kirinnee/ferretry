import { describe, it } from 'bun:test';
import should from 'should';
import { composerHoldsOtherText, paneHoldOf } from '../../../../daemon/lib/tmux/composer-screen.ts';
import type { DeliveryFrame } from '../../../../daemon/lib/tmux/delivery.ts';
import { classifySubmit, composerState } from '../../../../daemon/lib/tmux/delivery.ts';
import { readTallBox, rowsOf, tallTailEndsPayload } from '../../../../daemon/lib/tmux/tall-box.ts';

/**
 * A folded box that is not exactly ours after Enter (a person's word beside our text, a pane that changed its width) holds
 * a draft: never "delivered", never "absent", and only the LAST box on the screen counts.
 */
const COLUMNS = 80;
const WORDS =
  'status of the round is moved to built and the task has no live pull request linked while auto merge is not armed so merge only this exact commit when your topic grant covers it or the owner is asked'.split(
    ' ',
  );
const lines = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, row) => [`part${row + 1}`, ...WORDS.slice(row % 5, (row % 5) + 11)].join(' '));
const bar = (label = ''): string => `${'─'.repeat(3)}${label === '' ? '' : ` ${label} `}`.padEnd(COLUMNS, '─');
const folded = (hidden: number, shown: readonly string[]): string =>
  [
    '✻ Churned for 7s · done 7:27 AM',
    '',
    bar(`↑ ${hidden} more`),
    ...shown.map(row => `  ${row}`),
    bar(),
    '  ⏵⏵ bypass permissions on',
  ].join('\n');
const frameOf = (visible: string, cursorY = 3): DeliveryFrame =>
  ({ alive: true, dead: false, promptReady: false, visible, cursorX: 2, cursorY }) as DeliveryFrame;

const ours = lines(8);
const text = ours.join('\n');

describe('after Enter, a folded box that is not exactly ours is still holding', () => {
  it('should hold when the box shows our text exactly (Enter was swallowed)', () => {
    should(classifySubmit(frameOf(folded(1, ours.slice(1))), text, 'chars')).eql({ kind: 'holding' });
  });

  it('should hold when a person added a word after our text', () => {
    const shown = [...ours.slice(1)];
    shown[shown.length - 1] = `${shown[shown.length - 1]} wait`;
    should(classifySubmit(frameOf(folded(1, shown)), text, 'chars')).eql({ kind: 'holding' });
  });

  it('should hold when the pane changed its width and the rows are not the ones we counted', () => {
    should(classifySubmit(frameOf(folded(3, ours.slice(3))), text, 'chars')).eql({ kind: 'holding' });
  });

  it('should be delivered when the box is empty and the text stands only in the chat above it', () => {
    const chat = ours.map(row => `  ${row}`);
    const visible = [...chat, '', bar(), '❯\u00a0', bar(), '  ⏵⏵ bypass permissions on'].join('\n');
    should(classifySubmit({ ...frameOf(visible, chat.length + 3), promptReady: true }, text, 'chars')).eql({
      kind: 'delivered',
      outcome: 'handled-local',
    });
  });
});

describe('a folded box that is not exactly ours is never "absent"', () => {
  it('should be unknown when a person added a word after our text', () => {
    const shown = [...ours.slice(1)];
    shown[shown.length - 1] = `${shown[shown.length - 1]} wait`;
    should(paneHoldOf(folded(1, shown), { x: 2, y: 3 }, text, true)).equal('unknown');
  });

  it('should still be held (composer) when the box is exactly ours', () => {
    should(paneHoldOf(folded(1, ours.slice(1)), { x: 2, y: 3 }, text, true)).equal('composer');
  });
});

describe('only the last box on the screen counts', () => {
  /** A fold line of the conversation higher up, then an ordinary EMPTY box at the bottom. */
  const old = [
    bar('↑ 1 more'),
    ...ours.slice(1).map(row => `  ${row}`),
    bar(),
    '',
    bar(),
    '❯\u00a0',
    bar(),
    '  ⏵⏵ bypass permissions on',
  ].join('\n');

  it('should read no folded box when an ordinary box stands under the old fold line', () => {
    should(readTallBox(old)).equal(undefined);
  });

  it('should read the ordinary box under it as empty', () => {
    const promptRow = old.split('\n').findIndex(row => row.startsWith('❯'));
    should(composerState(frameOf(old, promptRow))).eql({ kind: 'empty' });
  });
});

/**
 * Words typed IN FRONT of ours (Kirin types "wait, " in the moment between the empty box and our text) usually leave the
 * row count as it was, because the last row has room. They move every break, so each shown row must be the row ours takes.
 */
describe('words in front of ours are not ours', () => {
  const PARAGRAPH =
    'the round is moved to built and the task has no live pull request linked while auto merge is not armed so merge only this exact commit when your topic grant covers it or the owner is asked and otherwise tell the owner it is ready';

  /** A plain greedy wrap of the test's own, one string per row, at the 76 columns of an 80-column pane. */
  const wrap = (text: string): readonly string[] => {
    const rows: string[] = [];
    let row = '';
    for (const word of text.split(' ')) {
      if (row !== '' && row.length + 1 + word.length > 76) {
        rows.push(row);
        row = word;
      } else row = row === '' ? word : `${row} ${word}`;
    }
    return [...rows, row];
  };
  const draw = (rows: readonly string[], hidden: number): string => folded(hidden, rows.slice(hidden));

  /** The first text of about 480 to 880 characters whose row count does not move when "wait, " is put in front of it. */
  const sameCount = ((): string => {
    for (let words = 70; words < 150; words += 1) {
      const text = Array.from(
        { length: words },
        (_, at) => PARAGRAPH.split(' ')[at % PARAGRAPH.split(' ').length],
      ).join(' ');
      if (text.length >= 480 && text.length <= 880 && wrap(text).length === wrap(`wait, ${text}`).length) return text;
    }
    throw new Error('no text keeps its row count');
  })();

  it('should have a text whose row count is the same with "wait, " in front (the case that was missed)', () => {
    should(wrap(`wait, ${sameCount}`)).have.length(wrap(sameCount).length);
  });

  it('should prove our text drawn as ours (one row hidden)', () => {
    should(tallTailEndsPayload(draw(wrap(sameCount), 1), sameCount)).equal(true);
  });

  it('should prove nothing for "wait, " + our text with the same row count, and hold other text', () => {
    const visible = draw(wrap(`wait, ${sameCount}`), 1);
    should(tallTailEndsPayload(visible, sameCount)).equal(false);
    should(composerHoldsOtherText(visible, { x: 2, y: 3 }, sameCount)).equal(true);
  });

  it('should count the spaces in front of a line into its first row', () => {
    const pair = `${'a'.repeat(35)} ${'b'.repeat(35)}`; // 71 characters: one row at 76
    should(rowsOf(pair, 80)).have.length(1);
    should(rowsOf(`    ${pair}`, 80)).have.length(1); // 75 with four spaces in front
    should(rowsOf(`        ${pair}`, 80)).have.length(2); // 79 with eight
  });

  it('should return the rows themselves, one string each', () => {
    should(rowsOf('one two\nthree', 80)).eql(['one two', 'three']);
  });
});

/**
 * Where Claude breaks a word longer than a row (a long file path) is not measured: rowsOf starts it on a new row, Claude may
 * continue the row before it. Where the two disagree there is no proof: never "delivered", never "absent", never typed twice.
 */
describe('a long path in the middle of a line, broken the other way', () => {
  const PATH = `/home/someone/a/very/long/made/up/directory/name/${'segment/'.repeat(8)}file.ts`;
  const text = [
    ...lines(6),
    `see ${PATH} and then go on with the rest of this sentence so that the tail is long enough to prove anything at all`,
  ].join('\n');

  /** Rows as a terminal that CONTINUES a long word on the row before it would draw them, at 76 columns. */
  const continued = (source: string): readonly string[] => {
    const rows: string[] = [];
    for (const line of source.split('\n')) {
      let row = '';
      for (const word of line.split(' ')) {
        if (row === '' || row.length + 1 + word.length <= 76) row = row === '' ? word : `${row} ${word}`;
        else if (word.length > 76) {
          const room = 76 - row.length - 1;
          rows.push(`${row} ${word.slice(0, room)}`);
          let rest = word.slice(room);
          while (rest.length > 76) {
            rows.push(rest.slice(0, 76));
            rest = rest.slice(76);
          }
          row = rest;
        } else {
          rows.push(row);
          row = word;
        }
      }
      rows.push(row);
    }
    return rows;
  };
  const drawn = (): string => folded(1, continued(text).slice(1));

  it('should be drawn differently from what rowsOf expects (the gap this row stands for)', () => {
    should(continued(text)).not.eql(rowsOf(text, 80));
  });

  it('should give no proof, so no Enter', () => {
    should(tallTailEndsPayload(drawn(), text)).equal(false);
  });

  it('should be holding after Enter, never delivered', () => {
    should(classifySubmit(frameOf(drawn()), text, 'chars')).eql({ kind: 'holding' });
  });

  it('should be unknown, never absent, so it is never typed again', () => {
    should(paneHoldOf(drawn(), { x: 2, y: 3 }, text, true)).equal('unknown');
  });
});
