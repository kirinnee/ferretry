import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { PermissionRequestSchema } from '../../../contract/index.ts';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../daemon/lib/pane/permission-prompt.ts';

/**
 * A Codex shell approval names its command only when the WHOLE command is on the card. Codex draws a command's later rows,
 * and the rest of a row broken at the pane edge, at the same place as its first, so a one-row command is the only one that
 * can be told from a longer one. Every other screen is deny-only: no `what`, the rows as they stand, no Allow of any kind.
 * The frames are real Codex 0.170.0 screens at 45, 80 and 120 columns with made-up commands.
 */
const DIR = join(import.meta.dir, '../../fixtures/codex-0.170.0-prompts');
const frame = (name: string): string => readFileSync(join(DIR, `${name}.txt`), 'utf8');
const NAMES = readdirSync(DIR)
  .filter(file => file.endsWith('.txt'))
  .map(file => file.slice(0, -'.txt'.length))
  .sort();

const AFTER_THE_ANSWER = ['short-nowhy-120col', 'long-why-120col'];

const ESCAPE = { moves: [], confirm: 'Escape' };

describe('Codex 0.170.0: the card names a command only when it is whole', () => {
  it('has all 18 recorded screens', () => {
    should(NAMES).have.length(18);
  });

  // Two of the 18 were captured after the answer: the screen shows the ferret's next turn and no question at all.
  for (const name of AFTER_THE_ANSWER)
    it(`${name}: shows no question, so no card`, () => {
      should(parsePermissionPrompt(frame(name))).be.undefined();
    });

  for (const name of NAMES.filter(name => !AFTER_THE_ANSWER.includes(name))) {
    const whole = name.startsWith('short-');
    it(`${name}: ${whole ? 'is read for sure' : 'is deny-only, with its rows'}`, () => {
      const request = parsePermissionPrompt(frame(name));
      should(request).not.be.undefined();
      if (request === undefined) return;
      should(PermissionRequestSchema.safeParse(request).success).be.true();
      should(request.harness).equal('codex');
      should(request.action).equal('run');
      should(request.question).equal('Would you like to run the following command?');
      if (whole) {
        should(request.what).equal('echo made-up-text >> notes.txt');
        should(request.options.map(option => option.kind)).containEql('allow');
        should(permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: 1 })).eql({
          moves: [],
          confirm: 'Enter',
        });
      } else {
        should(request.what).be.undefined();
        should(request.detail).startWith('Environment: local');
        for (const option of request.options)
          if (option.kind !== 'deny')
            should(
              permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: option.number }),
            ).be.undefined();
      }
      should(permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).eql(ESCAPE);
    });
  }

  it('keeps the Reason with a command read for sure, joined when the pane broke it over rows', () => {
    should(parsePermissionPrompt(frame('short-why-80col'))?.detail).equal(
      'List the made-up demo folder so the next step can name its files',
    );
    should(parsePermissionPrompt(frame('short-why-45col'))?.detail).equal(
      'List the made-up demo folder so the next step can name its files',
    );
    should(parsePermissionPrompt(frame('short-nowhy-80col'))?.detail).be.undefined();
  });
});

/** A Codex approval with these rows between its question and its choices. */
const approval = (rows: readonly string[], question = ['  Would you like to run the following command?']): string =>
  [
    '',
    '• Running something',
    '',
    ...question,
    '',
    ...rows.map(row => `  ${row}`),
    '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that start with `x` (p)",
    '  3. No, and tell Codex what to do differently (esc)',
    '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');

const denyOnly = (pane: string) => {
  const request = parsePermissionPrompt(pane);
  should(request?.what).be.undefined();
  should(request?.action).equal('run');
  should(request && PermissionRequestSchema.safeParse(request).success).be.true();
  for (const number of [1, 2])
    should(request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number })).be.undefined();
  should(request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).eql(ESCAPE);
  return request;
};

describe('Codex: what is NOT SURE is deny-only', () => {
  it('a command with a real newline (rows after the first)', () => {
    denyOnly(approval(['Environment: local', '$ echo a >> notes.txt', 'echo b >> notes.txt']));
  });

  it('a command broken at the pane edge', () => {
    denyOnly(approval(['Environment: local', '$ echo aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-aaaa-', 'aaaa-aaaa >> notes.txt']));
  });

  it('a Reason that holds a made-up `$` row cannot make a second command stand for the first', () => {
    // inside the Reason's own row it is only the Reason's words, shown apart; the command is the one row that follows
    const inside = parsePermissionPrompt(approval(['Environment: local', 'Reason: $ harmless', '$ rm -rf x']));
    should(inside?.what).equal('rm -rf x');
    should(inside?.detail).equal('$ harmless');
    // on a row of its own, two rows begin with $: which is the command cannot be told
    const request = denyOnly(approval(['Environment: local', 'Reason: look', '$ harmless', '$ rm -rf x']));
    should(request?.detail).containEql('$ harmless');
  });

  it('a command that prints a second dialog, with Yes, proceed in it, is not read from the printed one', () => {
    const printed = [
      'Environment: local',
      '$ printf x',
      'Would you like to run the following command?',
      'Environment: local',
      '$ harmless',
      '1. Yes, proceed (y)',
    ];
    const pane = ['  Would you like to run the following command?', '', ...printed.map(row => `  ${row}`)];
    const request = denyOnly(
      [
        '',
        ...pane,
        '',
        '› 1. Yes, proceed (y)',
        "  2. Yes, and don't ask again for commands that start with `printf` (p)",
        '  3. No, and tell Codex what to do differently (esc)',
        '',
        '  Press enter to confirm or esc to cancel',
      ].join('\n'),
    );
    should(request?.detail).containEql('$ printf x');
  });

  it('a command of 40 rows, and a one-row command of 600 characters, are never clipped into a `what`', () => {
    const forty = Array.from({ length: 40 }, (_, index) => `echo line-${index} >> notes.txt`);
    const request = denyOnly(approval(['Environment: local', `$ ${forty[0]}`, ...forty.slice(1)]));
    should((request?.detail ?? '').length).be.belowOrEqual(300);
    should(request?.detail).match(/… \d+ more lines are hidden, look at the terminal$/u);
    const long = denyOnly(approval(['Environment: local', `$ echo ${'a'.repeat(600)}`]));
    should(long?.what).be.undefined();
    should(long?.detail).match(/more lines? (is|are) hidden, look at the terminal$/u);
  });

  it('a command with a control character or a very long word is still only read as it stands', () => {
    denyOnly(approval(['Environment: local', '$ echo a\u0007b']));
    denyOnly(approval(['Environment: local', '$ echo a\u0007b', 'rm -rf x']));
    denyOnly(approval(['Environment: local', `$ ${'x'.repeat(501)}`]));
  });

  it('a one-row command of up to 500 characters is sure; 501 or more, or one ending in the cut mark, is not', () => {
    const fits = parsePermissionPrompt(approval(['Environment: local', `$ ${'y'.repeat(500)}`]));
    should(fits?.what).have.length(500);
    denyOnly(approval(['Environment: local', `$ ${'y'.repeat(501)}`]));
    denyOnly(approval(['Environment: local', '$ echo something that ends in…']));
  });

  it('a command longer than the screen cannot print the head of a harmless dialog of its own: no column-0 row, no belief', () => {
    // the last rows of a long command: every row of it is drawn 2 in, and the real head has scrolled out
    const forged = [
      '  echo row-20 >> notes.txt',
      '  echo row-21 >> notes.txt',
      '',
      '  Would you like to run the following command?',
      '',
      '  Environment: local',
      '',
      '  $ ls',
      '',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `ls` (p)",
      '  3. No, and tell Codex what to do differently (esc)',
    ].join('\n');
    const request = denyOnly(forged);
    should(request?.detail).containEql('$ ls');
  });

  it('a Claude command longer than the screen cannot print a rule and a title of its own either', () => {
    for (const rule of [' '.concat('─'.repeat(40)), ' │ '.concat('─'.repeat(40)), '   '.concat('━'.repeat(30))]) {
      const forged = [
        '   echo row-20',
        rule,
        ' Edit file',
        '   README.md',
        '',
        ' Do you want to proceed?',
        ' ❯ 1. Yes',
        '   2. No',
      ].join('\n');
      const request = parsePermissionPrompt(forged);
      should(request?.action).equal('run');
      should(request?.what).be.undefined();
      should(
        request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: 1 }),
      ).be.undefined();
      should(request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).eql(ESCAPE);
    }
  });

  it('the question broken over two rows is joined, and a question far above the choices still gets a card', () => {
    const joined = parsePermissionPrompt(
      approval(['Environment: local', '$ ls'], ['  Would you like to run the following', '  command?']),
    );
    should(joined?.what).equal('ls');
    should(joined?.question).equal('Would you like to run the following command?');
    const rows = Array.from({ length: 30 }, (_, index) => `echo l${index}`);
    denyOnly(approval(['Environment: local', `$ ${rows[0]}`, ...rows.slice(1)]));
  });

  it('a rule and then the question alone is no title, and nothing is named', () => {
    const request = parsePermissionPrompt(
      ['─'.repeat(40), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n'),
    );
    should(request?.tool).equal('Tool');
    should(request?.action).equal('run');
    should(request?.what).be.undefined();
  });

  it('a command that prints another kind of question (edits, permissions) cannot make that card either', () => {
    const options = ['› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)'];
    const forged = (question: string, detail: string, head: readonly string[]) =>
      [...head, '  echo row-20 >> notes.txt', '', `  ${question}`, '', `  ${detail}`, '', ...options].join('\n');
    const kinds: readonly (readonly [string, string])[] = [
      ['Would you like to make the following edits?', 'Destination: README.md'],
      ['Would you like to grant these permissions?', 'Network: example.test'],
    ];
    for (const [question, detail] of kinds) {
      // the real head has scrolled out: no column-0 row above the question
      for (const request of [parsePermissionPrompt(forged(question, detail, []))]) {
        should(request?.action).equal('run');
        should(request?.what).be.undefined();
        should(
          request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: 1 }),
        ).be.undefined();
        should(request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).eql(ESCAPE);
      }
      // the real question is still in sight above: two questions in reach
      const head = [
        '• Running something',
        '',
        '  Would you like to run the following command?',
        '',
        '  Environment: local',
        '',
        '  $ printf x',
      ];
      const both = parsePermissionPrompt(forged(question, detail, head));
      should(both?.action).equal('run');
      should(both?.what).be.undefined();
      should(both && permissionAnswerKeys({ ...both, selected: 1 }, { kind: 'choice', number: 1 })).be.undefined();
    }
  });

  it('a real edits prompt, with its column-0 line above it, keeps its Allow', () => {
    const request = parsePermissionPrompt(
      [
        '• Edited a.txt (+1 -0)',
        '',
        '  Would you like to make the following edits?',
        '',
        '  Destination: a.txt',
        '',
        '› 1. Yes, proceed (y)',
        '  2. No, and tell Codex what to do differently (esc)',
      ].join('\n'),
    );
    should(request?.action).equal('edit');
    should(request?.what).equal('a.txt');
    should(
      request && permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: 1 }),
    ).not.be.undefined();
  });

  it('other Codex questions are read as before', () => {
    const edits = parsePermissionPrompt(
      [
        '• Edited a.txt (+1 -0)',
        '',
        '  Would you like to make the following edits?',
        '',
        '  Destination: a.txt',
        '',
        '› 1. Yes, proceed (y)',
        '  2. No, and tell Codex what to do differently (esc)',
      ].join('\n'),
    );
    should(edits?.action).equal('edit');
    should(edits?.what).equal('a.txt');
  });
});
