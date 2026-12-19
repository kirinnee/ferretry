import { describe, it, spyOn } from 'bun:test';
import should from 'should';
import type { SecretName } from '@ferretry/core-vault/contract';
import { FakeRedaction } from '@ferretry/core-vault/contract/testing';
import type { Redaction } from '@ferretry/kernel/contract';
import {
  maskedInk,
  maskedText,
  redactCapture as redactWithScope,
} from '../../../../daemon/lib/terminal/redacted-capture.ts';
import type { TerminalCapture } from '../../../../daemon/lib/terminal/redraw.ts';

const ESC = '\u001b';
const RESET = `${ESC}[0m`;

/** The Vault's contract fake, holding these values: every read is one `Redaction.read` (§7.3). */
function redactorOf(...secrets: readonly string[]): Redaction {
  return new FakeRedaction(new Map(secrets.map((secret, at) => [`S${String(at)}` as SecretName, secret])));
}

/** One capture, masked inside one read scope, as the viewer stream masks it. */
const redactCapture = async (capture: TerminalCapture, redaction: Redaction): Promise<TerminalCapture> =>
  await redaction.read(scope => redactWithScope(capture, scope));

const captureOf = (lines: readonly string[]): TerminalCapture => ({
  lines,
  cols: 20,
  rows: lines.length,
  cursorX: 0,
  cursorY: 0,
  historySize: 0,
});

const visible = (line: string): string => line.replaceAll(new RegExp(`${ESC}\\[[0-9;]*m`, 'gu'), '');

describe('redactCapture', () => {
  it('should return the very same capture when nothing needs masking', async () => {
    const capture = captureOf([`${ESC}[31mred${RESET}`, 'plain']);

    should(await redactCapture(capture, redactorOf('hunter2'))).equal(capture);
  });

  it('I105 should overwrite the cells of a value in place, keep every code, and leave other rows byte for byte', async () => {
    const colour = `${ESC}[32mok${RESET}`;
    const out = await redactCapture(captureOf([colour, `${ESC}[1mpw: hunter2${RESET} tail`]), redactorOf('hunter2'));

    should(out.lines[0]).equal(colour);
    should(out.lines[1]).equal(`${ESC}[1mpw: *******${RESET} tail`);
    should(out.cols).equal(20);
  });

  it('should keep every row exactly as wide as it was, whatever the value', async () => {
    const lines = ['a', 'pw: x', 'pw: hunter2 done'];
    const out = await redactCapture(captureOf(lines), redactorOf('x', 'hunter2'));

    should(out.lines.map(line => visible(line).length)).eql(lines.map(line => line.length));
    should(out.lines.join('|')).not.containEql('hunter2');
  });

  it('I105 should cover a value that wrapped over two rows, a code between its halves, and nothing around it', async () => {
    const out = await redactCapture(
      captureOf([`pw: hunt${ESC}[0m`, `er2 done${ESC}[0m`, 'untouched']),
      redactorOf('hunter2'),
    );

    should(out.lines[0]).equal(`pw: ****${ESC}[0m`);
    should(out.lines[1]).equal(`*** done${ESC}[0m`);
    should(out.lines[2]).equal('untouched');
  });

  it('I106 should find a value that ends in spaces, which a trimmed capture would have lost', async () => {
    const out = await redactCapture(captureOf(['code: 654321 ']), redactorOf('654321 '));

    should(out.lines[0]).equal('code: *******');
    should(out.lines[0]).not.containEql('6');
  });

  it('should fill a wide character with two cells and a combining mark with none', async () => {
    const out = await redactCapture(captureOf(['x 密码 é y']), redactorOf('密码', 'é'));

    should(out.lines[0]).equal('x **** * y');
  });

  it('should cover a value made of astral characters whole, two cells each', async () => {
    const out = await redactCapture(captureOf(['go 🔑🔑 now']), redactorOf('🔑🔑'));

    should(out.lines[0]).equal('go **** now');
  });

  it('should drop non-colour escapes, which are metadata, and keep a marker already on screen as ordinary text', async () => {
    const out = await redactCapture(
      captureOf([`${ESC}]0;title\u0007[redacted:input A9] then hunter2`]),
      redactorOf('hunter2'),
    );

    should(out.lines[0]).equal('[redacted:input A9] then *******');
  });

  it('should drop a hyperlink payload even when the visible cells hold nothing to mask', async () => {
    const link = `${ESC}]8;;https://example.test/?code=hunter2${ESC}\\label${ESC}]8;;${ESC}\\`;
    const out = await redactCapture(
      captureOf([link, `${ESC}]8;;https://example.test/?code=hunter2 ${ESC}]8;;`]),
      redactorOf('hunter2'),
    );

    should(out.lines[0]).equal('label');
    should(out.lines.join('')).not.containEql('hunter2');
    should(out.lines[1]).equal('');
  });

  it('should keep colour codes and trim only what is neither text nor paint', async () => {
    const out = await redactCapture(
      captureOf([
        `${ESC}[44;7mab  ${ESC}[27m  ${ESC}[0m  `,
        `${ESC}[7;44mab${ESC}[49m  ${ESC}[0m  `,
        `${ESC}[48;2;1;2;3mab  ${ESC}[0m  `,
        `${ESC}[48:2::1:2:3mx ${ESC}[49m  `,
        `${ESC}[38;5;7mab ${ESC}[0m  `,
      ]),
      redactorOf('zzzz'),
    );

    should(out.lines[0]).equal(`${ESC}[44;7mab  ${ESC}[27m  ${ESC}[0m`);
    should(out.lines[1]).equal(`${ESC}[7;44mab${ESC}[49m  ${ESC}[0m`);
    should(out.lines[2]).equal(`${ESC}[48;2;1;2;3mab  ${ESC}[0m`);
    should(out.lines[3]).equal(`${ESC}[48:2::1:2:3mx ${ESC}[49m`);
    should(out.lines[4]).equal(`${ESC}[38;5;7mab${ESC}[0m`);
  });

  it('should count a single-cell wide-range neighbour (U+303F) as one cell and a CJK character as two', async () => {
    const out = await redactCapture(captureOf(['〿hunter2中']), redactorOf('〿hunter2中'));

    should(out.lines[0]).equal('*'.repeat(10));
  });

  it('should cover two values that sit side by side as one run', async () => {
    const out = await redactCapture(captureOf(['hunter2swordfish!']), redactorOf('hunter2', 'swordfish'));

    should(out.lines[0]).equal('****************!');
  });

  it('should cover held values that interact, with no marker for any of them to corrupt', async () => {
    // A value the daemon just typed and a held secret are one scope now: the Vault composes them (§7.3).
    const redactor = redactorOf('hunter2', ':', 'vault-token');

    const out = await redactCapture(captureOf(['hunter2: vault-token ok']), redactor);

    should(out.lines[0]).equal('******** *********** ok');
    should(out.lines[0]).not.containEql('hunter2');
  });

  it('I105 should fail the capture when the redactor cannot open', async () => {
    const broken: Redaction = { read: async () => Promise.reject(new Error('vault locked')) };

    await redactCapture(captureOf(['x']), broken).then(
      () => should.fail('resolved', 'rejected', 'expected a failure'),
      error => should((error as Error).message).equal('vault locked'),
    );
  });
});

describe('redactCapture row padding', () => {
  const cases: readonly [string, string, string][] = [
    ['plain padding', `ready $${' '.repeat(10)}`, 'ready $'],
    ['padding after a reset', `${ESC}[31mred${ESC}[39m${' '.repeat(5)}`, `${ESC}[31mred${ESC}[39m`],
    ['padding after a bare reset', `a${ESC}[m${'   '}`, `a${ESC}[m`],
    ['a background fill', `${ESC}[44mbar${' '.repeat(4)}${RESET}`, `${ESC}[44mbar${' '.repeat(4)}${RESET}`],
    ['a reversed fill', `${ESC}[7mbar${' '.repeat(2)}${RESET}`, `${ESC}[7mbar${' '.repeat(2)}${RESET}`],
    ['a bright background fill', `${ESC}[102mx  ${RESET}`, `${ESC}[102mx  ${RESET}`],
    ['a 256-colour background fill', `${ESC}[48;5;7mx  ${RESET}`, `${ESC}[48;5;7mx  ${RESET}`],
    ['a truecolour background fill', `${ESC}[48;2;1;2;3mx  ${RESET}`, `${ESC}[48;2;1;2;3mx  ${RESET}`],
    ['a foreground-only colour', `${ESC}[38;5;7mx${ESC}[39m  `, `${ESC}[38;5;7mx${ESC}[39m`],
    ['a truecolour foreground', `${ESC}[38;2;7;7;7mx  `, `${ESC}[38;2;7;7;7mx`],
    ['a background ended by default', `${ESC}[44mx${ESC}[49m  `, `${ESC}[44mx${ESC}[49m`],
    ['a reverse ended', `${ESC}[7mx${ESC}[27m  `, `${ESC}[7mx${ESC}[27m`],
  ];

  it.each(cases)('should treat %s', async (_name, row, expected) => {
    const out = await redactCapture(captureOf([row]), redactorOf('nothing-here'));

    should(out.lines[0]).equal(expected);
  });
});

/**
 * CORE-4b: the capture is read with ONE ask of the scope (the cells of every row joined end to end). Before, the grid was
 * asked and then the same cells again as one row; both joins are the same text, so both answers are the same. This is the
 * old two-ask rule, written out, against the new one-ask output.
 */
describe('redactCapture asks the scope once and covers what the two asks covered', () => {
  const legacyCovered = async (rows: readonly string[], redaction: Redaction): Promise<boolean[][]> =>
    await redaction.read(scope => {
      const grid = { columns: 20, rows: rows.map(row => [...row]) };
      const masked = scope.cells(grid);
      const run = scope.cells({ columns: 20, rows: [grid.rows.flat()] }).rows[0] ?? [];
      let start = 0;
      return grid.rows.map(row => {
        const at = start;
        start += row.length;
        const rowIndex = grid.rows.indexOf(row);
        return row.map(
          (char, cell) => (masked.rows[rowIndex]?.[cell] ?? char) !== char || (run[at + cell] ?? char) !== char,
        );
      });
    });

  const cases: readonly [string, readonly string[], readonly string[]][] = [
    ['a value inside a row', ['pw: hunter2 ok', 'next'], ['hunter2']],
    ['a value wrapped across two rows', ['pw: hunt', 'er2 done', 'x'], ['hunter2']],
    ['a value wrapped across three rows', ['ab', 'cd', 'ef', 'gh'], ['bcdefg']],
    ['two values, one overlapping the other', ['xx secret-one-two yy', 'secret-one-two'], ['secret-one', 'one-two']],
    ['a value ending a row and starting the next', ['aaaa1234', '1234bbbb'], ['1234']],
    ['wide and plain mixed', ['日本語 hunter2', 'tail'], ['hunter2', '日本']],
    ['nothing to hide', ['plain', 'rows'], ['hunter2']],
  ];

  for (const [name, rows, secrets] of cases)
    for (const sliced of [false, true])
      it(`${name} (${sliced ? 'cellsAsync' : 'cells'})`, async () => {
        const redaction = redactorOf(...secrets);
        const expected = await legacyCovered(rows, redaction);
        const out = await redaction.read(
          async scope =>
            await redactWithScope(
              captureOf(rows),
              sliced ? { ...scope, cellsAsync: async grid => scope.cells(grid) } : scope,
            ),
        );
        const shown = out.lines.map(line => visible(line));
        rows.forEach((row, at) => {
          // A covered wide character is one fill per column it takes; the rest of the row is as it was.
          const want = [...row]
            .map((char, cell) =>
              expected[at]?.[cell] === true ? '*'.repeat(char.charCodeAt(0) > 0x2e7f ? 2 : 1) : char,
            )
            .join('');
          should(shown[at]?.replace(/ +$/u, '')).equal(want.replace(/ +$/u, ''));
        });
      });

  it('a very large capture is read in slices and still masks a value wrapped across a slice boundary', async () => {
    const rows = Array.from({ length: 4000 }, (_, at) =>
      at % 500 === 499 ? 'pw: hunt' : at % 500 === 0 && at > 0 ? 'er2 done' : `line ${at}`,
    );
    const out = await redactorOf('hunter2').read(
      async scope => await redactWithScope(captureOf(rows), { ...scope, cellsAsync: async grid => scope.cells(grid) }),
    );
    for (let at = 499; at < 3999; at += 500) {
      should(visible(out.lines[at] ?? '')).equal('pw: ****');
      should(visible(out.lines[at + 1] ?? '')).equal('*** done');
    }
    should(out.lines.join('|')).not.containEql('hunter2');
  });
});

describe('redactCapture leaves no unmasked row in a RegExp static', () => {
  it('after reading rows with colour codes, a hyperlink escape and a wide character', async () => {
    const mark = 'unmasked-row-marker-0042';
    const rows = [
      `${ESC}[31m${mark} 日本${RESET}`,
      `${ESC}]8;;http://x.test\u0007link ${mark}${ESC}]8;;\u0007 hunter2`,
    ];
    /(?:)/u.exec('');
    await redactCapture(captureOf(rows), redactorOf('hunter2'));
    const held = [RegExp.input, RegExp.lastMatch, RegExp.leftContext, RegExp.rightContext, RegExp.lastParen].join(
      '\u0000',
    );
    should(held.includes(mark)).be.false();
  });
});

describe('redactCapture pacing and maskedText', () => {
  it('a slow read hands the loop a turn between rows and masks the same', async () => {
    const rows = Array.from({ length: 60 }, (_, at) => (at % 2 === 0 ? 'pw: hunt' : 'er2 done'));
    const redaction = redactorOf('hunter2');
    const fast = await redaction.read(async scope => await redactWithScope(captureOf(rows), scope));
    let now = 0;
    const clock = spyOn(performance, 'now').mockImplementation(() => (now += 9));
    try {
      const slow = await redaction.read(async scope => await redactWithScope(captureOf(rows), scope));
      should(slow.lines).eql(fast.lines);
      should(slow.lines[0]).equal('pw: ****');
    } finally {
      clock.mockRestore();
    }
  });

  it('masks a value split over three rows at every slice length, and emits no fragment of it unmasked', async () => {
    const secret = 'correct-horse-battery-staple';
    const rows = Array.from({ length: 90 }, (_, at) => ['pw: correct-ho', 'rse-battery-', 'staple done'][at % 3] ?? '');
    const redaction = redactorOf(secret);
    const fast = await redaction.read(async scope => await redactWithScope(captureOf(rows), scope));
    // A clock that moves 1, 3, 9 and 20 ms a call: a yield after every row, every third, or almost never.
    for (const step of [1, 3, 9, 20]) {
      let now = 0;
      const clock = spyOn(performance, 'now').mockImplementation(() => (now += step));
      try {
        const slow = await redaction.read(async scope => await redactWithScope(captureOf(rows), scope));
        should(slow.lines).eql(fast.lines);
      } finally {
        clock.mockRestore();
      }
    }
    should(fast.lines.slice(0, 3).map(visible)).eql(['pw: **********', '************', '****** done']);
    const shown = fast.lines.map(visible).join('');
    for (const part of ['correct-ho', 'rse-battery-', 'staple']) should(shown).not.containEql(part);
  });

  it('maskedText asks textAsync when the scope has it, and text when it has not', async () => {
    const plain = {
      text: (s: string) => s.replaceAll('hunter2', '[x]'),
      cells: (g: never) => g,
      lines: (l: never) => l,
    };
    should(await maskedText(plain as never, 'a hunter2')).equal('a [x]');
    should(await maskedText({ ...plain, textAsync: async (s: string) => `async:${s}` } as never, 'a hunter2')).equal(
      'async:a hunter2',
    );
  });
});

describe('maskedInk', () => {
  it('keeps the SGR codes and masks a known value cell for cell', async () => {
    const ink = `${ESC}[2mtoken hunter2${ESC}[22m\n${RESET}plain${RESET}`;
    const out = await redactorOf('hunter2').read(scope => maskedInk(scope, ink));
    should(out).equal(`${ESC}[2mtoken *******${ESC}[22m\n${RESET}plain${RESET}`);
  });
});
