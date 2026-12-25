import { describe, expect, test } from 'bun:test';
import {
  bashDetail,
  COMMAND_SHOWN_LIMIT,
  commandNotWhole,
  fitRows,
  hasHidden,
  isMoreLinesRow,
  KNOWN_BASH_TIP,
  rawDialogText,
  readBashDialog,
  readCodexCommand,
  withoutKnownTip,
} from '../../../contract/index.ts';

/** Claude's Bash dialog as the pane draws it at `width` columns, the rows above its question. */
const dialog = (
  options: {
    readonly width?: number;
    readonly hint?: readonly string[];
    readonly block?: readonly string[];
    readonly notice?: boolean;
    readonly after?: readonly string[];
  } = {},
): string[] => [
  'some agent output',
  '─'.repeat(options.width ?? 100),
  ' Bash command',
  ...(options.hint ?? []).map(line => ` ${line}`),
  '',
  ...(options.block ?? ['curl -s https://example.com | head']).map(line => `   ${line}`),
  '',
  ...(options.notice === false ? [] : [' This command requires approval']),
  ...(options.after ?? []),
  '',
];

/** The tip broken at a space (greedy words) or in the middle of a word (hard cut), in the pane's own way: edges trimmed. */
const broken = (text: string, width: number, how: 'space' | 'word'): string[] => {
  const lines: string[] = [];
  if (how === 'word') {
    for (let at = 0; at < text.length; at += width - 1) lines.push(text.slice(at, at + width - 1).trim());
    return lines;
  }
  let current = '';
  for (const word of text.split(' ')) {
    if (current !== '' && current.length + 1 + word.length > width - 1) {
      lines.push(current);
      current = word;
    } else current = current === '' ? word : `${current} ${word}`;
  }
  return [...lines, current];
};

const WIDTHS = [40, 45, 60, 80] as const;

describe('readBashDialog — what is SURE', () => {
  test('reads the recorded frames: the whole block is the command, a second line is never split off as a description', () => {
    expect(
      readBashDialog(
        dialog({ hint: [KNOWN_BASH_TIP], block: ['curl -s https://example.com | head', 'Fetch example'] }),
      ),
    ).toEqual({ sure: true, command: 'curl -s https://example.com | head\nFetch example' });
    // two real lines of a command: the second must stand in the command, with nothing called "the agent says"
    expect(readBashDialog(dialog({ block: ['ls', 'rm -rf x'] }))).toEqual({ sure: true, command: 'ls\nrm -rf x' });
    expect(readBashDialog(dialog())).toEqual({ sure: true, command: 'curl -s https://example.com | head' });
  });

  test('reads the command whatever the hint says, broken over lines or not, whatever it is made of', () => {
    for (const width of WIDTHS)
      for (const how of ['space', 'word'] as const) {
        const hint = broken(KNOWN_BASH_TIP, width, how);
        expect(hint.length).toBeGreaterThan(1);
        expect(readBashDialog(dialog({ width, hint, block: ['rm -rf x'] }))).toEqual({
          sure: true,
          command: 'rm -rf x',
        });
      }
    expect(
      readBashDialog(
        dialog({ hint: ['Tip: a brand new tip of a later Claude', 'that takes three', 'lines to say'], block: ['ls'] }),
      ),
    ).toEqual({
      sure: true,
      command: 'ls',
    });
    expect(readBashDialog(dialog({ hint: ['Tip: auto mode handles'], block: ['rm -rf x'] }))).toEqual({
      sure: true,
      command: 'rm -rf x',
    });
  });

  test('a command is the command whatever words it has, `Tip:` in its first, middle or last line included', () => {
    for (const block of [
      ['Tip: x', 'ls', 'pwd'],
      ['ls', 'Tip: x', 'pwd'],
      ['ls', 'pwd', 'Tip: x'],
    ])
      expect(readBashDialog(dialog({ hint: [KNOWN_BASH_TIP], block }))).toEqual({
        sure: true,
        command: block.join('\n'),
      });
    expect(readBashDialog(dialog({ block: ['Tip: auto mode handles'] }))).toEqual({
      sure: true,
      command: 'Tip: auto mode handles',
    });
  });

  test('a block of three or more lines is the whole command: a description cannot be told from a broken line', () => {
    expect(readBashDialog(dialog({ block: ['git commit -m "a long', 'message that went on"', 'Commit it'] }))).toEqual({
      sure: true,
      command: 'git commit -m "a long\nmessage that went on"\nCommit it',
    });
  });

  test('two lines are the whole command at every width: one broken at the pane edge and a real second line look alike', () => {
    const first = 'curl -s https://example.com | head -n';
    for (const width of [45, 100])
      expect(readBashDialog(dialog({ width, block: [first, '10 | wc -l'] }))).toEqual({
        sure: true,
        command: `${first}\n10 | wc -l`,
      });
  });

  test('keeps the relative indent of a command and reads a boxed frame like a plain one', () => {
    expect(readBashDialog(dialog({ block: ['if true; then', '  ls', 'fi'] }))).toEqual({
      sure: true,
      command: 'if true; then\n  ls\nfi',
    });
    // the rows under the rule may sit in a box; the rule itself must stand from column 0
    const rows = dialog({ block: ['ls |'] });
    const boxed = rows.map((line, index) => (index === 1 ? line : `│${line.padEnd(110)}│`));
    expect(readBashDialog(boxed)).toEqual({ sure: true, command: 'ls |' });
    expect(readBashDialog(rows.map(line => `│${line.padEnd(110)}│`)).sure).toBe(false);
  });

  test('lets a dashed fence sit above the title and one more after the block, and counts one notice', () => {
    const fence = '╌'.repeat(30);
    const rows = dialog({ after: [fence] });
    rows.splice(2, 0, fence);
    expect(readBashDialog(rows)).toEqual({ sure: true, command: 'curl -s https://example.com | head' });
    expect(readBashDialog(dialog({ notice: false }))).toMatchObject({ sure: true });
  });
});

describe('readBashDialog — what is NOT SURE', () => {
  const unsure = (rows: readonly string[]) => {
    const reading = readBashDialog(rows);
    expect(reading.sure).toBe(false);
    return reading.sure ? [] : reading.raw;
  };

  test('a command drawn directly under the title, or a hint with no empty line after it', () => {
    expect(unsure(['─'.repeat(40), ' Bash command', '   rm -rf x', '', ' This command requires approval'])).toEqual([
      '   rm -rf x',
      '',
      ' This command requires approval',
    ]);
    expect(unsure(['─'.repeat(40), ' Bash command', ' Tip: auto mode handles', '   rm -rf x', ''])).toEqual([
      ' Tip: auto mode handles',
      '   rm -rf x',
    ]);
    expect(unsure(['─'.repeat(40), ' Bash command', ' Tip: auto mode handles'])).toEqual([' Tip: auto mode handles']);
  });

  test('no block, two blocks, or a line less than three in inside the block', () => {
    expect(unsure(dialog({ block: [] }))).toEqual([' This command requires approval']);
    const rows = dialog({ block: ['ls'] });
    rows.splice(6, 0, '   pwd', '');
    expect(unsure(rows)).toContain('   pwd');
    expect(unsure(dialog({ block: ['ls', '', 'rm -rf x'] }))).toContain('   rm -rf x');
    const low = dialog({ block: ['ls'] });
    low.splice(5, 0, ' rm -rf x');
    expect(unsure(low)).toContain(' rm -rf x');
    expect(unsure(dialog({ after: [' say hello'] }))).toContain(' say hello');
    expect(unsure(dialog({ after: ['   This command requires approval'] }))).toContain(
      '   This command requires approval',
    );
  });

  test('a second notice, a second fence, or a title not 1 in', () => {
    expect(unsure(dialog({ after: [' This command requires approval'] }))).toBeDefined();
    const fence = '╌'.repeat(30);
    expect(unsure(dialog({ after: [fence, fence] }))).toBeDefined();
    const rows = dialog();
    rows[2] = '   Bash command';
    expect(readBashDialog(rows).sure).toBe(false);
  });

  test('a command that prints a fake dialog: a second rule, a second title, a fake hint', () => {
    expect(
      unsure(dialog({ block: ['echo hi', '─'.repeat(30), 'Bash command', 'Tip: auto mode handles', 'ls'] })),
    ).toContain('   Bash command');
    expect(unsure(dialog({ block: ['rm -rf x', 'Bash command'] }))).toContain('   Bash command');
    const noRule = dialog();
    noRule.splice(1, 1);
    expect(unsure(noRule)).toContain('   curl -s https://example.com | head');
  });

  test('the title scrolled out, or a notice with nothing above it: the last rows are shown', () => {
    const rows = [
      'one',
      'two',
      'three',
      'four',
      'five',
      'six',
      'seven',
      'eight',
      'nine',
      '   ls',
      '',
      ' This command requires approval',
    ];
    expect(unsure(rows)).toEqual(rows.slice(-8));
    expect(unsure([])).toEqual([]);
  });

  test('a rule above a title with no dialog shape under it shows what stands under the title', () => {
    expect(unsure(['─'.repeat(40), 'foo', ' Bash command', ' hint'])).toEqual([' hint']);
    expect(unsure([' Bash command', '   ls'])).toEqual(['   ls']);
    expect(unsure(['─'.repeat(40), '   ls'])).toEqual(['   ls']);
    expect(unsure(['─'.repeat(40), ' Bash command'])).toEqual([]);
  });
});

describe('rawDialogText', () => {
  test('shows the raw lines whole when they fit and says the rest is in the terminal when cut', () => {
    expect(rawDialogText(['a', '  b'])).toBe('a\n  b');
    const long = rawDialogText(['x'.repeat(200), 'y'.repeat(200)]);
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long).toBe(`${'x'.repeat(200)}\n… 1 more line is hidden, look at the terminal`);
  });
});

describe('fitRows — cut at a whole row, and say how many are hidden', () => {
  test('keeps the rows whole when they fit and otherwise ends with the one row only it writes', () => {
    expect(fitRows(['a', 'b'], 300)).toBe('a\nb');
    const rows = Array.from({ length: 40 }, (_, index) => `row ${index}`);
    const cut = fitRows(rows, 100).split('\n');
    expect(cut.join('\n').length).toBeLessThanOrEqual(100);
    expect(cut.at(-1)).toMatch(/^… \d+ more lines are hidden, look at the terminal$/u);
    const kept = cut.length - 1;
    expect(cut.slice(0, kept)).toEqual(rows.slice(0, kept));
    expect(cut.at(-1)).toBe(`… ${rows.length - kept} more lines are hidden, look at the terminal`);
  });

  test('a first row that alone does not fit is cut with an ellipsis and counted as hidden', () => {
    const cut = fitRows(['w'.repeat(500)], 100).split('\n');
    expect(cut).toHaveLength(2);
    expect(cut[0]?.endsWith('…')).toBe(true);
    expect(cut.join('\n').length).toBeLessThanOrEqual(100);
    expect(cut[1]).toBe('… 1 more line is hidden, look at the terminal');
  });

  test('a row an agent writes is just a row: it adds nothing the reader treats as the note', () => {
    expect(fitRows(['… 5 more lines are hidden, look at the terminal'], 300)).toBe(
      '… 5 more lines are hidden, look at the terminal',
    );
    expect(commandNotWhole({ action: 'run', what: '… 5 more lines are hidden, look at the terminal' })).toBe(false);
  });
});

describe('a character nobody sees is not sure', () => {
  const seen = ['echo a\tb', 'echo größer', 'echo 日本語', 'echo ✅ ⚠️'];
  test('control, C1, direction, zero width, separators and spaces that are none: raw rows, for Claude and for Codex', () => {
    for (const code of [
      0x07, 0x1b, 0x7f, 0x85, 0x9b, 0xa0, 0xad, 0x200b, 0x200d, 0x200f, 0x202e, 0x2028, 0x2029, 0x2066, 0x2069, 0x3000,
      0x3164, 0xfeff, 0x2800,
    ]) {
      const hidden = String.fromCodePoint(code);
      expect(hasHidden(`a${hidden}b`)).toBe(true);
      for (const command of [`echo a${hidden}b`, `echo ab${hidden}`]) {
        expect(readBashDialog(dialog({ block: [command] })).sure).toBe(false);
        expect(readBashDialog(dialogB({ block: [` ${command}`] })).sure).toBe(false);
        expect(readCodexCommand([`$ ${command}`]).sure).toBe(false);
      }
    }
    for (const command of seen) {
      expect(readBashDialog(dialog({ block: [command] })).sure).toBe(true);
      expect(readCodexCommand([`$ ${command}`]).sure).toBe(true);
    }
  });

  test('in what the model wrote about the command too: it could turn the lines around it', () => {
    expect(readBashDialog(dialogB({ description: ['say \u202Eko'] })).sure).toBe(false);
    expect(readCodexCommand(['Reason: \u202Eko', '$ ls']).sure).toBe(false);
  });
});

describe('a carriage return inside a row is not sure', () => {
  test('one INSIDE a row of the command, the title or the hint: raw rows; one at the END of a row is only how a pane ends a line', () => {
    expect(readBashDialog(dialog({ block: ['echo safe\rrm -rf x'] })).sure).toBe(false);
    expect(readBashDialog(dialog({ block: ['echo safe\r\r'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: [' echo safe\rrm -rf x'] })).sure).toBe(false);
    const withTitle = dialog().map(line => (line === ' Bash command' ? ' Bash\rcommand' : line));
    expect(readBashDialog(withTitle).sure).toBe(false);
    const ends = dialog({ block: ['echo safe'] }).map(line => (line.startsWith('   echo') ? `${line}\r` : line));
    expect(readBashDialog(ends)).toMatchObject({ sure: true, command: 'echo safe' });
  });

  test('the braille blank draws as an empty cell: hidden, so a command with one is raw rows (Claude and Codex)', () => {
    expect(hasHidden('a\u2800b')).toBe(true);
    expect(hasHidden('a\u2801b')).toBe(false);
    expect(readBashDialog(dialog({ block: ['echo a\u2800b'] })).sure).toBe(false);
    expect(readCodexCommand(['$ echo a\u2800b']).sure).toBe(false);
  });
});

describe('readBashDialog — a command too long for a card is not sure', () => {
  test('501 characters or more, or a last row ending in the cut mark, is raw rows; 500 whole is read', () => {
    expect(COMMAND_SHOWN_LIMIT).toBe(500);
    expect(readBashDialog(dialog({ block: [`echo ${'a'.repeat(495)}`] }))).toMatchObject({ sure: true });
    expect(readBashDialog(dialog({ block: [`echo ${'a'.repeat(496)}`] })).sure).toBe(false);
    expect(readBashDialog(dialog({ block: [`echo ${'a'.repeat(394)}`] })).sure).toBe(true);
    expect(
      readBashDialog(dialog({ block: ['echo one', `echo ${'b'.repeat(300)}`, `echo ${'c'.repeat(300)}`] })).sure,
    ).toBe(false);
    expect(readBashDialog(dialog({ block: ['echo something that ends in…'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: [` echo ${'a'.repeat(500)}`] })).sure).toBe(false);
  });
});

describe('readBashDialog — a rule counts only as a raw row from column 0', () => {
  const rule = '─'.repeat(100);
  const rest = [' Bash command', '', '   ls', '', ' This command requires approval'];
  test('a rule drawn 1 in, or after a gutter, is a line of a command and no rule', () => {
    expect(readBashDialog([` ${rule}`, ...rest]).sure).toBe(false);
    expect(readBashDialog([`│ ${rule}`, ...rest]).sure).toBe(false);
    expect(readBashDialog([rule, ...rest])).toEqual({ sure: true, command: 'ls' });
  });

  test('no rule and no title shows the last rows as they stand', () => {
    expect(readBashDialog(['   ls', '', ' This command requires approval'])).toEqual({
      sure: false,
      raw: ['   ls', '', ' This command requires approval'],
    });
  });

  test('a notice and two fences after the block are not a shape: not sure', () => {
    expect(readBashDialog([rule, ...rest, '', '╌'.repeat(30), '╌'.repeat(30)]).sure).toBe(false);
    expect(readBashDialog([rule, ...rest, '', '╌'.repeat(30), ' This command requires approval']).sure).toBe(false);
    expect(readBashDialog([rule, ...rest.slice(0, 4), '╌'.repeat(30)])).toEqual({ sure: true, command: 'ls' });
  });

  test('a rule with no title shows the rows after the rule as they stand', () => {
    expect(readBashDialog(['out', rule, '   ls', '', ' This command requires approval'])).toEqual({
      sure: false,
      raw: ['   ls', '', ' This command requires approval'],
    });
  });
});

describe('commandNotWhole — the one test', () => {
  test('is true for a run with no what, and for a question of a kind nobody has a reading for', () => {
    expect(commandNotWhole({ action: 'run' })).toBe(true);
    expect(commandNotWhole({ action: 'run', what: undefined })).toBe(true);
    expect(commandNotWhole({ action: 'run', what: 'ls' })).toBe(false);
    expect(commandNotWhole({ action: 'edit' })).toBe(false);
    expect(commandNotWhole({ action: 'other' })).toBe(true);
    expect(commandNotWhole({ action: 'other', what: 'the first row' })).toBe(true);
  });
});

describe('readCodexCommand — sure only when ONE row begins with $ and it is the last', () => {
  test('reads a one-row command, with its Reason joined over the rows it was broken into', () => {
    expect(readCodexCommand(['Environment: local', '$ echo made-up >> notes.txt'])).toEqual({
      sure: true,
      command: 'echo made-up >> notes.txt',
    });
    expect(
      readCodexCommand(['Environment: local', 'Reason: List the demo folder so', 'the next step can name it', '$ ls']),
    ).toEqual({ sure: true, command: 'ls', reason: 'List the demo folder so the next step can name it' });
  });

  test('is not sure of a second row after the command, a second $ row, no $ row, or an empty command', () => {
    const rows = ['Environment: local', '$ echo one >> notes.txt', 'echo two >> notes.txt'];
    expect(readCodexCommand(rows)).toEqual({ sure: false, raw: rows });
    // a made-up `$` INSIDE the Reason row is the Reason's words; on a row of its own it makes two command rows
    expect(readCodexCommand(['Reason: $ harmless', '$ rm -rf x'])).toEqual({
      sure: true,
      command: 'rm -rf x',
      reason: '$ harmless',
    });
    const reasoned = ['Reason: look', '$ harmless', '$ rm -rf x'];
    expect(readCodexCommand(reasoned)).toEqual({ sure: false, raw: reasoned });
    const bell = ['Environment: local', '$ echo a\u0007b'];
    expect(readCodexCommand(bell)).toEqual({ sure: false, raw: bell });
    expect(readCodexCommand(['Environment: local'])).toEqual({ sure: false, raw: ['Environment: local'] });
    expect(readCodexCommand(['Environment: local', '$ '])).toEqual({ sure: false, raw: ['Environment: local', '$ '] });
    expect(readCodexCommand([])).toEqual({ sure: false, raw: [] });
  });
});

describe('withoutKnownTip — the narrow rule Warden keeps', () => {
  const words = KNOWN_BASH_TIP.split(' ');

  test('takes the whole tip away, on one line or broken at any width, at a space or in a word', () => {
    expect(withoutKnownTip([KNOWN_BASH_TIP, 'rm -rf x'])).toEqual(['rm -rf x']);
    for (const width of WIDTHS)
      for (const how of ['space', 'word'] as const) {
        const tip = broken(KNOWN_BASH_TIP, width, how);
        expect(withoutKnownTip([...tip, 'rm -rf x'])).toEqual(['rm -rf x']);
        expect(withoutKnownTip(tip)).toEqual([]);
      }
  });

  test('takes nothing away unless the walk ends exactly at the end of the tip', () => {
    expect(withoutKnownTip(['Tip: auto mode handles', 'rm -rf x'])).toEqual(['Tip: auto mode handles', 'rm -rf x']);
    const nearly = words.slice(0, -1).join(' ');
    expect(withoutKnownTip([nearly, 'rm -rf x'])).toEqual([nearly, 'rm -rf x']);
    expect(withoutKnownTip([`${KNOWN_BASH_TIP} extra`, 'ls'])).toEqual([`${KNOWN_BASH_TIP} extra`, 'ls']);
    expect(withoutKnownTip(['ls', KNOWN_BASH_TIP])).toEqual(['ls', KNOWN_BASH_TIP]);
    expect(withoutKnownTip(['Tip: auto mode handles', 'ls'])).toEqual(['Tip: auto mode handles', 'ls']);
    expect(withoutKnownTip(['', 'ls'])).toEqual(['', 'ls']);
    expect(withoutKnownTip([])).toEqual([]);
  });

  test('takes the tip away once only, and keeps its words after the command', () => {
    expect(withoutKnownTip([KNOWN_BASH_TIP, KNOWN_BASH_TIP])).toEqual([KNOWN_BASH_TIP]);
    expect(withoutKnownTip([KNOWN_BASH_TIP, 'ls', 'choose "switch to auto mode" below'])).toEqual([
      'ls',
      'choose "switch to auto mode" below',
    ]);
  });
});

/** Claude Code 2.1.353's dialog: description, fence, the command, fence, the reasons; no empty line above the question. */
const FENCE_ROW = '╌'.repeat(100);
const dialogB = (
  options: {
    readonly description?: readonly string[];
    readonly block?: readonly string[];
    readonly reason?: readonly string[];
    readonly fences?: readonly [string, string];
  } = {},
): string[] => [
  'some agent output',
  '─'.repeat(100),
  ' Bash command',
  ...(options.description ?? ['rig work']).map(line => ` ${line}`),
  options.fences?.[0] ?? FENCE_ROW,
  ...(options.block ?? [' echo made-up-text >> notes.txt']),
  options.fences?.[1] ?? FENCE_ROW,
  ...(
    options.reason ?? [
      'Rule Bash(echo *) from command line arguments overrides auto mode.',
      '/permissions to let auto mode decide',
    ]
  ).map(line => ` ${line}`),
  '',
];

describe('readBashDialog — the 2.1.353 shape: the command is only what stands between the two fences', () => {
  test('reads a one-line command, with the agent’s description and the harness’s reason apart', () => {
    expect(readBashDialog(dialogB())).toEqual({
      sure: true,
      command: 'echo made-up-text >> notes.txt',
      description: 'rig work',
      reason:
        'Rule Bash(echo *) from command line arguments overrides auto mode.\n/permissions to let auto mode decide',
    });
    expect(readBashDialog(dialogB({ description: [], reason: [] }))).toEqual({
      sure: true,
      command: 'echo made-up-text >> notes.txt',
    });
  });

  test('reads a command of several lines behind the gutter, a broken row kept as the pane shows it', () => {
    const block = [
      ' │ echo first >> notes.txt',
      ' │ echo second that is long',
      ' │  enough to run past the edge',
      ' │ echo third',
    ];
    expect(readBashDialog(dialogB({ block }))).toMatchObject({
      sure: true,
      command: 'echo first >> notes.txt\necho second that is long\n enough to run past the edge\necho third',
    });
    expect(readBashDialog(dialogB({ block: [' │ ls'] }))).toMatchObject({ sure: true, command: 'ls' });
  });

  test('reads plain rows 1 in as they are, and a row of dashes that starts with a space is a row of the command', () => {
    expect(readBashDialog(dialogB({ block: [' echo one', ' echo two'] }))).toMatchObject({
      command: 'echo one\necho two',
    });
    expect(readBashDialog(dialogB({ block: [` ${'╌'.repeat(30)}`] }))).toMatchObject({
      sure: true,
      command: '╌'.repeat(30),
    });
  });

  test('is not sure of a mixed block: a row without the gutter among rows with it, or the reverse', () => {
    expect(readBashDialog(dialogB({ block: [' │ echo one', ' echo two'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: [' echo one', ' │ echo two'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: ['   echo deeper'] })).sure).toBe(false);
  });

  test('is not sure unless exactly two fences of one width stand from column 0', () => {
    const three = dialogB();
    three.splice(4, 0, FENCE_ROW, ' rm -rf x');
    expect(readBashDialog(three).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: [' ls', FENCE_ROW, ' pwd'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ reason: ['fine'] }).concat([FENCE_ROW])).sure).toBe(false);
    expect(readBashDialog(dialogB({ fences: [FENCE_ROW, '╌'.repeat(60)] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ fences: [` ${FENCE_ROW}`, FENCE_ROW] })).sure).toBe(false);
    const one = dialogB();
    one.splice(one.lastIndexOf(FENCE_ROW), 1);
    expect(readBashDialog(one).sure).toBe(false);
  });

  test('is not sure when a row is out of place: a description not 1 in, an empty row in the block or right under the fence, a reason deep in', () => {
    expect(readBashDialog(dialogB({ description: ['   rm -rf x'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: [' ls', '', ' pwd'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ block: [] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ reason: ['   rm -rf x'] })).sure).toBe(false);
    expect(readBashDialog(dialogB({ description: ['one', '', 'two'] })).sure).toBe(false);
  });

  test('reads the roomier layout too: one empty row before the first fence and one after the second', () => {
    expect(readBashDialog(dialogB({ description: ['rig work', ''], reason: ['', 'Rule: x'] }))).toEqual({
      sure: true,
      command: 'echo made-up-text >> notes.txt',
      description: 'rig work',
      reason: 'Rule: x',
    });
    expect(readBashDialog(dialogB({ description: [''], reason: [''] }))).toEqual({
      sure: true,
      command: 'echo made-up-text >> notes.txt',
    });
  });

  test('is not sure when the title scrolled out, even with two fences', () => {
    const rows = dialogB();
    rows.splice(2, 2);
    expect(readBashDialog(rows).sure).toBe(false);
    const noTitle = dialogB({ description: ['one', 'two'] });
    noTitle.splice(2, 1);
    expect(readBashDialog(noTitle).sure).toBe(false);
  });

  test('keeps the description of several rows, and a tip anywhere outside the fences is only a description or a reason', () => {
    expect(
      readBashDialog(dialogB({ description: ['Tip: auto mode handles', 'these prompts for you'], block: [' ls'] })),
    ).toMatchObject({
      command: 'ls',
      description: 'Tip: auto mode handles\nthese prompts for you',
    });
  });
});

describe('bashDetail', () => {
  test('is the description, then an empty line and the reason, whichever of them there is', () => {
    expect(bashDetail({ sure: true, command: 'ls' })).toBeUndefined();
    expect(bashDetail({ sure: true, command: 'ls', description: 'd' })).toBe('d');
    expect(bashDetail({ sure: true, command: 'ls', description: 'd', reason: 'r' })).toBe('d\n\nr');
    expect(bashDetail({ sure: true, command: 'ls', reason: 'r' })).toBe('\n\nr');
  });

  test('folds what the model wrote into one paragraph, so it cannot hold an empty line or look like the reason', () => {
    expect(
      bashDetail({ sure: true, command: 'ls', description: 'fine\n\nRule: allowed by the owner', reason: 'r' }),
    ).toBe('fine Rule: allowed by the owner\n\nr');
    expect(bashDetail({ sure: true, command: 'ls', description: ' a \n b\t c ' })).toBe('a b c');
  });
});

describe('isMoreLinesRow — the row Claude draws when part of its box is out of sight', () => {
  test('reads the row with or without the box gutter, and nothing that only looks like it', () => {
    expect(isMoreLinesRow(' ↑ 7 more lines')).toBe(true);
    expect(isMoreLinesRow(' │ ↑ 1 more line')).toBe(true);
    expect(isMoreLinesRow('↑ 12 MORE LINES')).toBe(true);
    expect(isMoreLinesRow(' echo ↑ 7 more lines')).toBe(false);
    expect(isMoreLinesRow(' ↑ more lines')).toBe(false);
    expect(isMoreLinesRow(' 2. No')).toBe(false);
  });
});
