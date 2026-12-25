import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { parseHarnessDialog } from '../../../../daemon/lib/tmux/harness-dialog.ts';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../../daemon/lib/tmux/permission-prompt.ts';

/**
 * A NARROW PANE (40 columns: a phone) BREAKS WHAT CLAUDE DRAWS OVER ROWS. The question is joined (up to three rows touching each other),
 * a path is named only when it stands whole on one row, and a Claude frame with a dashed rule or "tab to amend" is a tool dialog whatever
 * its question looks like: never a general dialog, only Deny. Claude writes an invisible character out as its letters (\`<U+200B>\`): only
 * Deny, with a sentence. Real 2.1.353 frames (paths made up); the rest made-up text.
 */
const real = (name: string): string =>
  readFileSync(join(import.meta.dir, '../../../fixtures/narrow-pane', `claude-2.1.353-${name}.txt`), 'utf8');
const RULE = '─'.repeat(40);
const FENCE = '╌'.repeat(40);
const frame = (opts: {
  readonly title?: string;
  readonly path: readonly string[];
  readonly question: readonly string[];
  readonly fence?: boolean;
  readonly hint?: string;
}): string =>
  [
    '● Write(x)',
    '',
    RULE,
    ` ${opts.title ?? 'Overwrite file'}`,
    ...opts.path.map(row => ` ${row}`),
    ...(opts.fence === false ? [] : [FENCE, '  1 -old', '  1 +new', FENCE]),
    ...opts.question.map(row => (row === '' ? '' : ` ${row}`)),
    ' ❯ 1. Yes',
    '   2. No',
    '',
    ` ${opts.hint ?? 'tab to amend · esc to cancel'}`,
  ].join('\n');
const allowed = (pane: string): boolean => {
  const request = parsePermissionPrompt(pane);
  return request !== undefined && permissionAnswerKeys(request, { kind: 'choice', number: 1 }) !== undefined;
};
const denied = (pane: string): boolean => {
  const request = parsePermissionPrompt(pane);
  return request !== undefined && permissionAnswerKeys(request, { kind: 'deny' }) !== undefined;
};

describe('a question broken over rows by a narrow pane', () => {
  it('the real "Overwrite file" screens at 40 and 120 columns read the same: the file, the question joined, Allow offered', () => {
    for (const size of ['40x24', '40x50', '120x24']) {
      const request = parsePermissionPrompt(real(`overwrite-${size}`));
      should(request?.tool).equal('Write');
      should(request?.action).equal('edit');
      should(request?.what).equal('permit-over.txt');
      should(request?.question).equal('Do you want to overwrite permit-over.txt?');
      should(allowed(real(`overwrite-${size}`))).be.true();
      should(denied(real(`overwrite-${size}`))).be.true();
    }
  });

  it('three rows join, an empty row between them stops the join, and a fourth row is too far: then only Deny, never a general dialog', () => {
    const three = frame({ path: ['x.txt'], question: ['Do you want to overwrite', 'a/b/c', 'd.txt?'] });
    should(parsePermissionPrompt(three)?.question).equal('Do you want to overwrite a/b/c d.txt?');
    should(allowed(three)).be.true();
    for (const question of [
      ['Do you want to overwrite', '', 'x.txt?'],
      ['Do you want to', 'overwrite', 'a/b', 'c.txt?'],
    ]) {
      const pane = frame({ path: ['x.txt'], question });
      const request = parsePermissionPrompt(pane);
      should(request?.action).equal('run');
      should(request?.what).be.undefined();
      should(allowed(pane)).be.false();
      should(denied(pane)).be.true();
    }
  });

  it('a dashed rule over the choices, or "tab to amend" under them, makes it a tool dialog even with no question at all', () => {
    const noRows = [
      '● x',
      '',
      RULE,
      ' Something',
      FENCE,
      ' ❯ 1. Yes',
      '   2. No',
      '',
      ' enter to confirm · esc to cancel',
    ].join('\n');
    const request = parsePermissionPrompt(noRows);
    should(request?.question).equal('Do you want to proceed?');
    should(allowed(noRows)).be.false();
    should(denied(noRows)).be.true();
    const amend = ['● x', '', ' What is this?', ' ❯ 1. Yes', '   2. No', '', ' tab to amend · esc to cancel'].join(
      '\n',
    );
    should(parsePermissionPrompt(amend)?.question).equal('What is this?');
    should(allowed(amend)).be.false();
    should(denied(amend)).be.true();
  });

  it('a countdown Claude spells into the question row is folded out first: the dialog reads like any other, with the same id each second', () => {
    const prompt = (name: string): string =>
      readFileSync(join(import.meta.dir, '../../../fixtures/permission-prompts', `claude-2.1.353-${name}.txt`), 'utf8');
    // One row, or broken over two by the narrow pane (a countdown breaks like any words).
    const withCountdown = (pane: string, question: string, clock: string, wrapAt?: string): string => {
      const rows = `${question} (auto-refuse in ${clock})`;
      return pane.replace(
        ` ${question}`,
        ` ${wrapAt === undefined ? rows : rows.replace(` ${wrapAt}`, `\n ${wrapAt}`)}`,
      );
    };
    const cases: readonly (readonly [string, string, string, string | undefined])[] = [
      [real('overwrite-120x24'), 'Do you want to overwrite permit-over.txt?', '', undefined],
      [real('overwrite-40x24'), 'permit-over.txt?', '', undefined],
      [real('overwrite-40x24'), 'permit-over.txt?', '', 'in'],
      [real('overwrite-40x50'), 'permit-over.txt?', '', 'in'],
      [prompt('bash-short-100'), 'Do you want to proceed?', '', undefined],
      [prompt('bash-short-45'), 'Do you want to proceed?', '', undefined],
      [prompt('bash-short-45'), 'Do you want to proceed?', '', '1:52)'],
    ];
    for (const [pane, question, , wrapAt] of cases) {
      const plain = parsePermissionPrompt(pane);
      should(plain).not.equal(undefined);
      const early = withCountdown(
        pane,
        question,
        '1:52',
        wrapAt === '1:52)' ? wrapAt : wrapAt === 'in' ? 'in' : undefined,
      );
      const late = withCountdown(
        pane,
        question,
        '1:51',
        wrapAt === '1:52)' ? '1:51)' : wrapAt === 'in' ? 'in' : undefined,
      );
      should(early).not.equal(pane);
      const request = parsePermissionPrompt(early);
      should(request?.id).equal(plain?.id);
      should(parsePermissionPrompt(late)?.id).equal(plain?.id);
      should(request?.what).equal(plain?.what);
      should(request?.question).equal(plain?.question);
      should(JSON.stringify(request)).not.containEql('auto-refuse');
      // The general dialog reader gives nothing for it: no Yes, no "don't ask again", no auto mode.
      should(parseHarnessDialog(early)).be.undefined();
      should(allowed(early)).equal(allowed(pane));
      should(denied(early)).be.true();
    }
  });

  it('the countdown is folded only in the question row: the same words in a command, a path or a description stand whole, in the id', () => {
    const prompt = (name: string): string =>
      readFileSync(join(import.meta.dir, '../../../fixtures/permission-prompts', `claude-2.1.353-${name}.txt`), 'utf8');
    const plain = prompt('bash-short-100');
    const COUNTDOWN = '(auto-refuse in 0:01)';
    // 1. a command that ENDS in those very words
    // (the command stands twice in the pane: in the chat above, and in the dialog's own rows; only the dialog's row is changed)
    const ROW = '\n echo made-up-text >> notes.txt\n';
    const ending = plain.replace(ROW, `\n echo made-up-text >> notes.txt # ${COUNTDOWN}\n`);
    should(ending).not.equal(plain);
    const endRequest = parsePermissionPrompt(ending);
    should(endRequest?.what?.includes(COUNTDOWN) || endRequest?.detail?.includes(COUNTDOWN)).be.true();
    should(endRequest?.id).not.equal(parsePermissionPrompt(plain)?.id);
    // 2. a line of its own in the command that reads like the question with a countdown
    const own = plain.replace(ROW, `\n echo made-up-text\n Do you want to proceed? ${COUNTDOWN}\n`);
    const ownRequest = parsePermissionPrompt(own);
    should(
      ownRequest?.what?.includes(`Do you want to proceed? ${COUNTDOWN}`) || ownRequest?.detail?.includes(COUNTDOWN),
    ).be.true();
    should(ownRequest?.id).not.equal(endRequest?.id);
    should(ownRequest?.id).not.equal(parsePermissionPrompt(plain)?.id);
    // 3. two commands that differ only in such a text are TWO ids; the countdown beside the real question still folds
    const other = plain.replace(ROW, '\n echo made-up-text >> notes.txt # (auto-refuse in 0:02)\n');
    should(parsePermissionPrompt(other)?.id).not.equal(endRequest?.id);
    const both = ending.replace('Do you want to proceed?', 'Do you want to proceed? (auto-refuse in 1:52)');
    should(parsePermissionPrompt(both)?.id).equal(endRequest?.id);
    // 4. a path that ends in those words stands whole
    const path = real('overwrite-120x24').replace(' permit-over.txt\n', ` permit-over.txt ${COUNTDOWN}\n`);
    should(path).not.equal(real('overwrite-120x24'));
    const pathRequest = parsePermissionPrompt(path);
    should(pathRequest?.what).equal(`permit-over.txt ${COUNTDOWN}`);
    should(pathRequest?.id).not.equal(parsePermissionPrompt(real('overwrite-120x24'))?.id);
    // 5. the same in a description the model wrote about it (the rows between the title and the first dashed rule)
    const described = plain.replace(' rig work\n', ` rig work ${COUNTDOWN}\n`);
    should(described).not.equal(plain);
    should(parsePermissionPrompt(described)?.id).not.equal(parsePermissionPrompt(plain)?.id);
  });

  it('a list with neither a dashed rule nor "tab to amend" is still not a permission question', () => {
    const list = ['● Pick one', ' ❯ 1. A', '   2. B', '', ' enter to confirm · esc to cancel'].join('\n');
    should(parsePermissionPrompt(list)).be.undefined();
  });
});

describe('a path is named only when it stands whole on one row', () => {
  it('a path broken over two rows names no file: the rows as they stand, only Deny', () => {
    const pane = frame({
      path: ['src/very/long/pa', 'th/file.txt'],
      question: ['Do you want to overwrite', 'th/file.txt?'],
    });
    const request = parsePermissionPrompt(pane);
    should(request?.action).equal('other');
    should(request?.what).equal('src/very/long/pa\nth/file.txt');
    should(allowed(pane)).be.false();
    should(denied(pane)).be.true();
  });

  it('no path row, or one that ends in a cut mark, is not whole either', () => {
    for (const path of [[], ['src/very/long/…']]) {
      const pane = frame({ path, question: ['Do you want to overwrite x.txt?'] });
      should(parsePermissionPrompt(pane)?.action).equal('other');
      should(allowed(pane)).be.false();
    }
  });

  it('a whole path of every path title is named', () => {
    const read = frame({
      title: 'Read file',
      path: ['Read(src/a.ts)'],
      fence: false,
      question: ['Do you want to proceed?'],
    });
    should(parsePermissionPrompt(read)?.what).equal('src/a.ts');
    for (const [title, tool] of [
      ['Edit file', 'Edit'],
      ['Create file', 'Write'],
    ] as const) {
      const request = parsePermissionPrompt(
        frame({ title, path: ['src/a.ts'], question: ['Do you want to make this edit to a.ts?'] }),
      );
      should(request?.tool).equal(tool);
      should(request?.what).equal('src/a.ts');
    }
  });
});

describe('an invisible character Claude writes out as its letters is only Deny, with a sentence', () => {
  it('the real screens: a command with <U+200B> in it (80 and 120 columns)', () => {
    for (const size of ['80x24', '120x24']) {
      const pane = real(`zwsp-${size}`);
      const request = parsePermissionPrompt(pane);
      should(request?.tool).equal('Bash');
      should(request?.what).be.undefined();
      should(request?.detail?.startsWith('It has an invisible character in it.')).be.true();
      should(allowed(pane)).be.false();
      should(denied(pane)).be.true();
    }
  });

  it('a path that holds the letters is only Deny with the sentence; a real hidden character is only Deny too', () => {
    const written = frame({ path: ['a<U+200B>b.txt'], question: ['Do you want to overwrite a<U+200B>b.txt?'] });
    const request = parsePermissionPrompt(written);
    should(request?.what).be.undefined();
    should(request?.detail?.startsWith('It has an invisible character in it.')).be.true();
    should(allowed(written)).be.false();
    const real0 = frame({ path: ['a\u200Bb.txt'], question: ['Do you want to overwrite x?'] });
    should(parsePermissionPrompt(real0)?.what).be.undefined();
    should(parsePermissionPrompt(real0)?.detail?.startsWith('It has an invisible')).be.false();
    should(allowed(real0)).be.false();
  });

  it('four to six hex digits only, in either case', () => {
    for (const [letters, hidden] of [
      ['<U+200B>', true],
      ['<u+1f600>', true],
      ['<U+20>', false],
      ['<U+1234567>', false],
      ['<U+XYZW>', false],
    ] as const) {
      const pane = frame({ path: [`a${letters}b.txt`], question: ['Do you want to overwrite x?'] });
      should(parsePermissionPrompt(pane)?.what === undefined).equal(hidden);
    }
  });
});
