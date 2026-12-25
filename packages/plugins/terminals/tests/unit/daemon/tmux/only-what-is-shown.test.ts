import { describe, it } from 'bun:test';
import should from 'should';
import { parsePermissionPrompt, permissionAnswerKeys } from '../../../../daemon/lib/tmux/permission-prompt.ts';

/** What the card does not show can only be denied: an Allow exists only for a question somebody has a sure reading for. */
const RULE = '─'.repeat(100);
const FENCE = '╌'.repeat(100);

const claude = (
  title: string,
  command: readonly string[],
  options: readonly string[] = ['Yes', 'No'],
  says = 'Say ok',
) =>
  [
    '● Working on it',
    '',
    RULE,
    ` ${title}`,
    ` ${says}`,
    FENCE,
    ...command.map(line => ` ${line}`),
    FENCE,
    ' Do you want to proceed?',
    ...options.map((label, index) => ` ${index === 0 ? '❯' : ' '} ${index + 1}. ${label}`),
    '',
    ' Esc to cancel · Tab to amend',
  ].join('\n');

const codex = (question: string, rows: readonly string[]) =>
  [
    '• Running something',
    '',
    `  ${question}`,
    '',
    ...rows.map(line => `  ${line}`),
    '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that start with `x` (p)",
    '  3. No, and tell Codex what to do differently (esc)',
    '',
    '  Press enter to confirm or esc to cancel',
  ].join('\n');

const allowed = (pane: string): boolean => {
  const request = parsePermissionPrompt(pane);
  if (request === undefined) throw new Error('no question was read');
  should(permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'deny' })).not.be.undefined();
  return request.options.some(
    option =>
      option.kind !== 'deny' &&
      permissionAnswerKeys({ ...request, selected: 1 }, { kind: 'choice', number: option.number }) !== undefined,
  );
};

const RUN = 'Would you like to run the following command?';

describe('what the card does not show can only be denied', () => {
  it('a Claude row that repeats a command ending in "(y)" does not make the frame Codex’s: the command stays on the card', () => {
    const pane = claude(
      'Bash command',
      ['rm -rf src # (y)'],
      ['Yes', "Yes, and don't ask again for: rm -rf src # (y)", 'No'],
    );
    const request = parsePermissionPrompt(pane);
    should(request?.harness).not.equal('codex');
    should(request?.tool).equal('Bash');
    should(request?.what).equal('rm -rf src # (y)');
  });

  it('a title nobody has a reading for has no Allow', () => {
    for (const title of [
      'Bash command (unsandboxed)',
      'Bash command · from helper',
      'PowerShell command',
      'Notebook edit',
    ])
      should(allowed(claude(title, ['rm -rf src']))).be.false();
    should(allowed(claude('Bash command', ['echo ok']))).be.true();
  });

  it('a Codex question nobody has a reading for has no Allow, and neither has one for more permissions', () => {
    for (const question of ['Would you like to do this?', 'Would you like to grant these permissions?'])
      should(allowed(codex(question, ['$ rm -rf src']))).be.false();
    should(allowed(codex(RUN, ['$ echo ok']))).be.true();
  });

  it('a character nobody sees takes the Allow away, wherever it stands and whatever is asked', () => {
    for (const hidden of ['\u202E', '\u200B', '\u009B', '\uFEFF']) {
      should(allowed(claude('Bash command', [`echo a${hidden}b`]))).be.false();
      should(allowed(claude('Bash command', ['echo ok'], ['Yes', 'No'], `Say ${hidden}ok`))).be.false();
      should(allowed(claude('Fetch', [`https://example.test/${hidden}a`]))).be.false();
      should(allowed(codex(RUN, [`$ echo ab${hidden}`]))).be.false();
      should(allowed(codex(RUN, [`Reason: ${hidden}ok`, '$ echo ok']))).be.false();
      should(allowed(codex('Would you like to make the following edits?', [`Destination: a${hidden}b.ts`]))).be.false();
    }
    should(allowed(codex('Would you like to make the following edits?', ['Destination: ab.ts']))).be.true();
    // An edit's own lines are on no card: what stands in them takes nothing away.
    should(
      allowed(
        [
          RULE,
          ' Edit file',
          ' a.ts',
          FENCE,
          ' 1 + a\u200Bb',
          FENCE,
          ' Do you want to proceed?',
          ' ❯ 1. Yes',
          '   2. No',
        ].join('\n'),
      ),
    ).be.true();
    should(
      allowed(
        [
          RULE,
          ' Edit file',
          ' a\u202E.ts',
          FENCE,
          ' 1 + ab',
          FENCE,
          ' Do you want to proceed?',
          ' ❯ 1. Yes',
          '   2. No',
        ].join('\n'),
      ),
    ).be.false();
  });

  it('a write over a file that exists, and a notebook edit, name the file and can be allowed; its new text takes nothing away', () => {
    const dialog = (title: string, path: string, question: string, text = 'x') =>
      [
        RULE,
        ` ${title}`,
        ` ${path}`,
        FENCE,
        `  1 ${text}`,
        FENCE,
        ` ${question}`,
        ' ❯ 1. Yes',
        '   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)',
        '   3. No',
        '',
        ' Esc to cancel · Tab to amend',
      ].join('\n');
    for (const [title, path, question, tool] of [
      ['Overwrite file', 'notes.txt', 'Do you want to overwrite notes.txt?', 'Write'],
      ['Edit notebook', 'plot.ipynb', 'Do you want to make this edit to plot.ipynb?', 'NotebookEdit'],
    ] as const) {
      const request = parsePermissionPrompt(dialog(title, path, question));
      // `edit`, never `create`: the file is there already.
      should(request).match({ tool, action: 'edit', what: path, question });
      should(allowed(dialog(title, path, question))).be.true();
      should(allowed(dialog(title, path, question, 'a\u200Bb'))).be.true();
      should(allowed(dialog(title, `a\u202E${path}`, question))).be.false();
    }
  });
});
