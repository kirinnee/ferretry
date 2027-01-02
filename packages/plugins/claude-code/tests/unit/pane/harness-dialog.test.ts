import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import should from 'should';
import { type HarnessDialog, type HarnessDialogOption, HarnessDialogSchema } from '../../../contract/index.ts';
import {
  dialogCursorMoves,
  paneBlockingDialog,
  parseHarnessDialog,
  readHarnessDialogFrame,
} from '../../../daemon/lib/pane/harness-dialog.ts';

/**
 * The harness's own dialog a pane is parked on, read off real captured Claude Code frames
 * (2.1.220 and 2.1.281); the synthetic frames below reach the branches no fixture happens to take.
 */

const DIALOGS = join(import.meta.dir, '../../fixtures/harness-dialogs');
const PERMISSIONS = join(import.meta.dir, '../../fixtures/permission-prompts');
const LOGIN_ENDED = join(import.meta.dir, '../../fixtures/login-ended');
const fixture = (name: string): string => readFileSync(join(DIALOGS, `${name}.txt`), 'utf8');

const RULE = '─'.repeat(40);

const opt = (number: number, label: string, grantsTrust = false, detail?: string): HarnessDialogOption => ({
  number,
  label,
  ...(detail === undefined ? {} : { detail }),
  grantsTrust,
});

type Shape = Omit<HarnessDialog, 'id'>;

/** What both recordings (80 and 120 columns) read as: the same words, one answer. */
const AUTO_MODE_NOTICE: Shape = {
  harness: 'claude-code',
  kind: 'other',
  title: "We're changing auto mode to no longer charge for classifier requests in Claude Code.",
  body: "However, this session isn't eligible because your requests go through api.deepseek.com, which isn't compatible with this update. Auto mode works for now, and its classifier requests are billed as before. These classifier requests will end by February 16, 2027. After that, in sessions like this one, actions that need a check ask you first or don't run. Auto mode will need a Claude model. Otherwise, use another permission mode. To fix it and access the new version of auto mode, ask your gateway to implement: https://code.claude.com/docs/en/auto-mode-classifier-billing",
  options: [opt(1, 'Continue')],
  escape: 'cancel',
  selected: 1,
};

const MCP_BODY =
  'MCP servers may execute code or access system resources. All tool calls require approval. Learn\nmore in the MCP documentation.';
const MCP_OPTIONS = [
  opt(1, 'Use this MCP server', true),
  opt(2, 'Use this and all future MCP servers in this project', true),
  opt(3, 'Continue without using this MCP server'),
];
const SETTINGS_BODY = [
  '/home/dev/.claude/settings.json',
  '├ hooks: "hooks" must be an object mapping event names to matcher arrays; received string. This',
  'field was ignored.',
  '└ permissions.defaultMode: Invalid value. Expected one of: "acceptEdits", "auto",',
  '"bypassPermissions", "default", "dontAsk", "plan"',
  'Learn more: https://code.claude.com/docs/en/hooks',
  'Valid modes: "acceptEdits" (ask before file changes), "plan" (analysis only),',
  '"bypassPermissions" (auto-accept all), or "default" (standard behavior)',
  'Learn more: https://code.claude.com/docs/en/iam#permission-modes',
  'Files with errors are skipped entirely, not just the invalid settings.',
].join('\n');
const SETTINGS_OPTIONS = [
  opt(1, 'Fix with Claude'),
  opt(2, 'Exit and fix manually'),
  opt(3, 'Continue without these settings'),
];

const EXPECTED: Readonly<Record<string, Shape>> = {
  'claude-2.1.220-mcp-servers': {
    harness: 'claude-code',
    kind: 'mcp-servers',
    title: 'New MCP server found in this project: docs',
    body: MCP_BODY,
    options: MCP_OPTIONS,
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.281-mcp-servers': {
    harness: 'claude-code',
    kind: 'mcp-servers',
    title: 'New MCP server found in this project: docs',
    body: MCP_BODY,
    options: MCP_OPTIONS,
    escape: 'cancel',
    selected: 3,
  },
  'claude-2.1.220-settings-error': {
    harness: 'claude-code',
    kind: 'settings-error',
    title: 'Settings Error',
    body: SETTINGS_BODY,
    options: SETTINGS_OPTIONS,
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.281-settings-error': {
    harness: 'claude-code',
    kind: 'settings-error',
    title: 'Settings Error',
    body: SETTINGS_BODY,
    options: SETTINGS_OPTIONS,
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.281-spend-limit': {
    harness: 'claude-code',
    kind: 'usage-limit',
    title: 'What do you want to do?',
    body: "You've hit your org's monthly spend limit · run /usage-credits to ask your admin for a higher limit",
    options: [
      opt(1, 'Stop and wait for limit to reset'),
      opt(2, 'Wait here, then continue automatically at Nov 1, 12am'),
      opt(3, 'Ask your admin for more usage'),
    ],
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.327-directory-trust': {
    harness: 'claude-code',
    kind: 'directory-trust',
    title: 'Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open',
    body: [
      "source project, or work from your team). If not, take a moment to review what's in this folder first.",
      "Claude Code'll be able to read, edit, and execute files here.",
      'Security guide',
    ].join('\n'),
    options: [opt(1, 'No, exit'), opt(2, 'Yes, I trust this folder', true)],
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.327-api-key': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Detected a custom API key in your environment',
    body: 'ANTHROPIC_API_KEY: sk-ant-...FAKEFAKEFAKEFAKEFAKE\nDo you want to use this API key?',
    options: [opt(1, 'Yes'), opt(2, 'No (recommended)')],
    escape: 'cancel',
    selected: 2,
  },
  'claude-2.1.327-bypass-warning': {
    harness: 'claude-code',
    kind: 'other',
    title: 'WARNING: Claude Code running in Bypass Permissions mode',
    body: [
      'In Bypass Permissions mode, Claude Code will not ask for your approval before running potentially',
      'dangerous commands.',
      'This mode should only be used in a sandboxed container/VM that has restricted internet access and can',
      'easily be restored if damaged.',
      'By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.',
      'https://code.claude.com/docs/en/security',
    ].join('\n'),
    options: [opt(1, 'No, exit'), opt(2, 'Yes, I accept')],
    escape: 'cancel',
    selected: 1,
  },
  // A notice with no rows (drawn by `--chrome`): nothing to select, answered by Esc alone.
  'claude-2.1.327-chrome-notice': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Claude in Chrome',
    body: [
      'Claude can use Chrome through its extension: open sites, fill forms, take screenshots, record GIFs, and',
      'read console logs and network requests.',
      'Requires the Chrome extension. Get started at https://claude.ai/chrome',
      'Site-level permissions are inherited from the Chrome extension. Manage permissions in the Chrome extension',
      'settings to control which sites Claude can browse, click, and type on.',
      'For more info, use /chrome or visit https://code.claude.com/docs/en/chrome',
    ].join('\n'),
    options: [],
    escape: 'close',
  },
  // A full page with one answer (2.1.353, a login that is not Anthropic's own): Enter continues, Esc cancels.
  'claude-2.1.353-auto-mode-notice-120': AUTO_MODE_NOTICE,
  'claude-2.1.353-auto-mode-notice-80': AUTO_MODE_NOTICE,
  // A screen one of its own commands opened, where the input box was: nothing to choose here, Esc closes it. The last is a small pane
  // whose footer wraps and whose heading has run off the top.
  'claude-2.1.353-panel-cost-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Settings',
    options: [],
    escape: 'close',
  },
  'claude-2.1.353-panel-mcp-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'MCP servers',
    options: [],
    escape: 'close',
  },
  'claude-2.1.353-panel-model-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Select model',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.353-panel-rewind-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Rewind',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.327-panel-model-60': {
    harness: 'claude-code',
    kind: 'other',
    title: 'A screen of Claude Code',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.327-panel-rewind-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Rewind',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.353-panel-tasks-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Background',
    options: [],
    escape: 'close',
  },
  'claude-2.1.353-panel-add-dir-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Add directory to workspace',
    options: [],
    escape: 'cancel',
  },
  // The one whose rows are answers.
  'claude-2.1.353-panel-login-80': {
    harness: 'claude-code',
    kind: 'other',
    title: 'Login',
    body: 'Claude Code can be used with your Claude subscription or billed based on API\nusage through your Console account.\nSelect login method:',
    options: [
      opt(1, 'Claude account with subscription · Individual, Team, or Enterprise'),
      opt(2, 'Anthropic Console account · API usage billing'),
      opt(3, '3rd-party platform · Bedrock, Microsoft Foundry, Google Vertex AI'),
    ],
    escape: 'cancel',
    selected: 1,
  },
};

const parsed = (name: string): HarnessDialog => parseHarnessDialog(fixture(name)) as HarnessDialog;
const withoutId = ({ id: _id, ...rest }: HarnessDialog): Shape => rest;

describe('parseHarnessDialog — real captured panes', () => {
  it('has an expectation for every fixture, and no fixture is left unread', () => {
    const onDisk = readdirSync(DIALOGS)
      .map(file => file.replace(/\.txt$/u, ''))
      .sort();
    should(Object.keys(EXPECTED).sort()).deepEqual(onDisk);
  });

  for (const name of Object.keys(EXPECTED)) {
    it(`reads ${name} exactly`, () => {
      const actual = parsed(name);
      should(withoutId(actual)).deepEqual(EXPECTED[name] as Shape);
      should(HarnessDialogSchema.safeParse(actual).success).be.true();
    });
  }

  it('reads an unchanged fixture as the same dialog, run after run', () => {
    const [first, second] = [parsed('claude-2.1.220-settings-error'), parsed('claude-2.1.220-settings-error')];
    should(first).deepEqual(second);
    should(first.id).match(/^[0-9a-f]{16}$/u);
  });

  it('gives another id to another dialog', () => {
    const ids = ['claude-2.1.220-mcp-servers', 'claude-2.1.220-settings-error', 'claude-2.1.281-spend-limit'].map(
      name => parsed(name).id,
    );
    should(new Set(ids).size).equal(ids.length);
  });

  it('reads the same dialog across harness versions when only the cursor differs', () => {
    const [old, current] = [parsed('claude-2.1.220-mcp-servers'), parsed('claude-2.1.281-mcp-servers')];
    // 2.1.281 draws no digits and parks on row 3; what a person decides on is unchanged.
    should({ same: old.id === current.id, old: old.selected, current: current.selected }).deepEqual({
      same: true,
      old: 1,
      current: 3,
    });
  });

  it('reads a CRLF frame the same as an LF one', () => {
    const actual = parseHarnessDialog(fixture('claude-2.1.281-settings-error').replaceAll('\n', '\r\n'));
    should(actual).deepEqual(parsed('claude-2.1.281-settings-error'));
  });
});

describe('parseHarnessDialog — what is not a dialog', () => {
  it('reads no dialog off any tool-permission prompt, which has its own path', () => {
    const actual = Object.fromEntries(
      readdirSync(PERMISSIONS).map(file => [file, parseHarnessDialog(readFileSync(join(PERMISSIONS, file), 'utf8'))]),
    );
    should(Object.values(actual).filter(dialog => dialog !== undefined)).deepEqual([]);
    should(Object.keys(actual).length).be.above(10);
  });

  it('reads no dialog off an idle Claude frame or an empty one', () => {
    const claude = ['● Done.', '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\n');
    should([parseHarnessDialog(claude), parseHarnessDialog('')]).deepEqual([undefined, undefined]);
  });

  it('reads no dialog when the key-hint footer is not the last line', () => {
    const frame = [RULE, '  Pick one', '', '❯ 1. A', '  2. B', '', '  Enter to confirm · Esc to cancel', 'more'].join(
      '\n',
    );
    should(parseHarnessDialog(frame)).be.undefined();
  });

  it('reads no dialog from a list with no cursor on any row', () => {
    const frame = [RULE, '  Pick one', '', '  1. A', '  2. B', '', '  Enter to confirm · Esc to cancel'].join('\n');
    should(parseHarnessDialog(frame)).be.undefined();
  });
});

describe('parseHarnessDialog — shapes no fixture draws', () => {
  it('reads a Claude dialog by its ❯ cursor and its full-width rule', () => {
    const frame = [
      'earlier agent output that is not part of the dialog',
      RULE,
      '  Pick a flavour',
      '',
      '  Only one is mild.',
      '',
      '❯ 1. Vanilla',
      '  2. Chocolate',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');
    should(withoutId(parseHarnessDialog(frame) as HarnessDialog)).deepEqual({
      harness: 'claude-code',
      kind: 'other',
      title: 'Pick a flavour',
      body: 'Only one is mild.',
      options: [opt(1, 'Vanilla'), opt(2, 'Chocolate')],
      escape: 'cancel',
      selected: 1,
    });
  });

  it('joins the description lines under a numbered row into that row’s one detail', () => {
    const frame = [
      RULE,
      '  Pick a plan',
      '',
      '❯ 1. Pay as you go',
      '     Pay for what you use',
      '     and nothing more',
      '  2. Subscribe',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');
    const dialog = parseHarnessDialog(frame) as HarnessDialog;
    should(dialog.options.map(option => [option.label, option.detail])).deepEqual([
      ['Pay as you go', 'Pay for what you use and nothing more'],
      ['Subscribe', undefined],
    ]);
  });

  it('with no rule over it, takes the header up to two blank lines in a row, keeping a single blank inside it', () => {
    const frame = [
      '  earlier agent output that is not part of the dialog',
      '',
      '',
      '  Pick a flavour',
      '',
      '  Only one is mild.',
      '',
      '❯ 1. Vanilla',
      '  2. Chocolate',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');
    const dialog = parseHarnessDialog(frame) as HarnessDialog;
    should([dialog.title, dialog.body]).deepEqual(['Pick a flavour', 'Only one is mild.']);
  });

  it('with no rule over it, stops the header at the edge of a box', () => {
    const frame = [
      '╭──────────────╮',
      '│ some tool    │',
      '  Pick a flavour',
      '  Only one is mild.',
      '❯ 1. Vanilla',
      '  2. Chocolate',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');
    const dialog = parseHarnessDialog(frame) as HarnessDialog;
    should([dialog.title, dialog.body]).deepEqual(['Pick a flavour', 'Only one is mild.']);
  });

  it('clips a long title to its limit, ending in an ellipsis', () => {
    const frame = [RULE, `  ${'T'.repeat(400)}`, '', '❯ 1. A', '  2. B', '', '  Enter to confirm · Esc to cancel'].join(
      '\n',
    );
    const dialog = parseHarnessDialog(frame) as HarnessDialog;
    should(dialog.title).equal(`${'T'.repeat(299)}…`);
    should(HarnessDialogSchema.safeParse(dialog).success).be.true();
  });
});

describe('parseHarnessDialog — what choosing a row grants', () => {
  const grants = (frame: string): boolean[] =>
    (parseHarnessDialog(frame) as HarnessDialog).options.map(option => option.grantsTrust);

  it('marks the folder-trust dialog’s yes, and not its no', () => {
    const frame = [
      RULE,
      ' Accessing workspace:',
      '',
      ' /work/project',
      '',
      ' Quick safety check: Is this a project you created or one you trust?',
      '',
      ' ❯ 1. Yes, I trust this folder',
      '   2. No, exit',
      '',
      ' Enter to confirm · Esc to cancel',
    ].join('\n');
    const actual = parseHarnessDialog(frame) as HarnessDialog;
    should(actual.kind).equal('directory-trust');
    should(grants(frame)).deepEqual([true, false]);
  });

  it('marks only the MCP choices that use the server', () => {
    should(parsed('claude-2.1.220-mcp-servers').options.map(option => option.grantsTrust)).deepEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('dialogCursorMoves', () => {
  const dialog = parsed('claude-2.1.220-settings-error');

  it('moves down by the distance to a row below the cursor', () => {
    should(dialogCursorMoves(dialog, 3)).eql(['Down', 'Down']);
  });

  it('moves up by the distance to a row above the cursor', () => {
    should(dialogCursorMoves({ ...dialog, selected: 3 }, 1)).eql(['Up', 'Up']);
  });

  it('moves nowhere when the cursor is already on the row', () => {
    should(dialogCursorMoves(dialog, 1)).eql([]);
  });

  it('answers nothing for a row the dialog does not list', () => {
    should(dialogCursorMoves(dialog, 4)).be.undefined();
  });

  it('moves with the closed form keys alone, never a digit', () => {
    should(dialogCursorMoves(dialog, 2)).eql(['Down']);
  });
});

describe('paneBlockingDialog', () => {
  it('says nothing when the pane shows no dialog', () => {
    should(paneBlockingDialog('just output')).be.undefined();
  });

  it('names the dialog by its title', () => {
    should(paneBlockingDialog(fixture('claude-2.1.220-settings-error'))).equal(
      `Harness dialog — ${parsed('claude-2.1.220-settings-error').title}`,
    );
  });
});

describe('the usage-limit dialog', () => {
  it('should read the live spend-limit frame as a usage-limit dialog carrying the notice', () => {
    // Act
    const dialog = parseHarnessDialog(fixture('claude-2.1.281-spend-limit'));

    // Assert
    should(dialog?.kind).equal('usage-limit');
    should(dialog?.title).equal('What do you want to do?');
    should(dialog?.body).startWith("You've hit your org's monthly spend limit");
    should(dialog?.body).containEql('admin for a higher limit');
    should(dialog?.options.map(option => option.label)).deepEqual([
      'Stop and wait for limit to reset',
      'Wait here, then continue automatically at Nov 1, 12am',
      'Ask your admin for more usage',
    ]);
    should(HarnessDialogSchema.safeParse(dialog).success).be.true();
  });

  it('should still read the dialog when the notice is not on screen', () => {
    // Arrange
    const frame = [
      '❯ /rate-limit-options',
      '',
      RULE,
      '  What do you want to do?',
      '',
      '  ❯ 1. Stop and wait for limit to reset',
      '    2. Ask your admin for more usage',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');

    // Act
    const dialog = parseHarnessDialog(frame);

    // Assert
    should(dialog?.kind).equal('usage-limit');
    should(dialog?.body).be.undefined();
  });

  it('should not call another dialog a usage limit just because the title is generic', () => {
    // Arrange
    const frame = [
      RULE,
      '  What do you want to do?',
      '',
      '  ❯ 1. Open the file',
      '    2. Close the file',
      '',
      '  Enter to confirm · Esc to cancel',
    ].join('\n');

    // Act
    const dialog = parseHarnessDialog(frame);

    // Assert
    should(dialog?.kind).not.equal('usage-limit');
  });
});

describe('parseHarnessDialog — one cursor row or no dialog to answer', () => {
  it('reads no dialog when two rows show a cursor', () => {
    const frame = fixture('claude-2.1.220-settings-error');
    const both = frame.replace(/^(\s*)\s\s(?=2\.)/mu, '$1❯ ');

    should(both).not.equal(frame);
    should(parseHarnessDialog(both)).be.undefined();
  });

  it('reads no dialog when no row shows a cursor', () => {
    const frame = fixture('claude-2.1.220-settings-error');

    should(parseHarnessDialog(frame.replace(/^(\s*)❯\s(?=1\.)/mu, '$1  '))).be.undefined();
  });
});

describe('readHarnessDialogFrame — a dialog whose cursor cannot be read is still a dialog', () => {
  const frame = fixture('claude-2.1.220-settings-error');
  const bare = frame.replace(/^(\s*)❯\s(?=1\.)/mu, '$1  ');
  const both = frame.replace(/^(\s*)\s\s(?=2\.)/mu, '$1❯ ');

  it('names the same dialog under the same id with the cursor missing, with no selected row', () => {
    const read = readHarnessDialogFrame(frame);
    const unread = readHarnessDialogFrame(bare);

    should(read?.cursorRead).be.true();
    should(unread?.cursorRead).be.false();
    should(unread?.dialog.selected).be.undefined();
    should(unread?.names).containEql(read?.dialog.id);
    should(unread?.dialog.options).eql(read?.dialog.options);
  });

  it('names the same dialog with two cursors, and still reads no dialog through parseHarnessDialog', () => {
    const unread = readHarnessDialogFrame(both);

    should(unread?.cursorRead).be.false();
    should(unread?.names).containEql(parseHarnessDialog(frame)?.id);
    should(parseHarnessDialog(both)).be.undefined();
    should(parseHarnessDialog(bare)).be.undefined();
    should(paneBlockingDialog(bare)).be.undefined();
  });

  it('names a Codex dialog with no cursor under its own id: the harness is not guessed from a glyph that is not there', () => {
    const codex = readFileSync(
      join(import.meta.dir, '../../fixtures/codex-harness-dialogs/codex-0.156.1-hooks-review.txt'),
      'utf8',
    );
    const read = readHarnessDialogFrame(codex);
    const unread = readHarnessDialogFrame(codex.replace(/^(\s*)›\s(?=\d\.)/mu, '$1  '));

    should(read?.dialog.harness).equal('codex');
    should(unread?.cursorRead).be.false();
    should(unread?.names).containEql(read?.dialog.id);
    should(unread?.names).containEql(read?.names[1]);
  });

  it('reads nothing from a frame with no dialog in it', () => {
    should(readHarnessDialogFrame('❯ \n  ? for shortcuts')).be.undefined();
  });
});

describe('readHarnessDialogFrame — every shipped dialog fixture, cursor removed, is still its dialog', () => {
  const CODEX = join(import.meta.dir, '../../fixtures/codex-harness-dialogs');
  /** The frame with its LAST cursor glyph blanked: the cursor row is the lowest line that draws one. */
  const unmark = (frame: string): string => {
    const lines = frame.split('\n');
    const at = lines.findLastIndex(line => /^\s*[❯›>]\s/u.test(line));
    return lines.map((line, index) => (index === at ? line.replace(/^(\s*)[❯›>]\s/u, '$1  ') : line)).join('\n');
  };
  const shipped = [
    ...readdirSync(DIALOGS).map(file => join(DIALOGS, file)),
    ...readdirSync(CODEX).map(file => join(CODEX, file)),
  ];

  it('names every fixture that draws a cursor row under the same id, with no selected row', () => {
    const checked: string[] = [];
    for (const path of shipped) {
      // An UNNAMED list drawn with no digits and no cursor is not a dialog by design (the markerless case below): these
      // two screens are `other`, and the home keys / startup answers clear them before a person could see a redraw.
      if (/claude-2\.1\.327-(?:api-key|bypass-warning)/u.test(path)) continue;
      // The auto-mode notice has no list: the `❯` above its rule is the prompt echo, not a cursor row, so blanking it changes nothing.
      if (/claude-2\.1\.353-auto-mode-notice/u.test(path)) continue;
      const frame = readFileSync(path, 'utf8');
      const read = readHarnessDialogFrame(frame);
      if (read === undefined || !read.cursorRead || read.dialog.options.length === 0) continue;
      const bare = unmark(frame);
      if (bare === frame) continue;
      const unread = readHarnessDialogFrame(bare);
      should({ path, cursorRead: unread?.cursorRead }).eql({ path, cursorRead: false });
      should(unread?.dialog.selected).be.undefined();
      should(unread?.names).containEql(read.dialog.id);
      should(unread?.dialog.options).eql(read.dialog.options);
      checked.push(path);
    }
    should(checked.length).be.above(8);
  });

  it('keeps the unnumbered Claude 2.1.281 MCP list: same id, no guessed row, never an answerable dialog', () => {
    const frame = fixture('claude-2.1.281-mcp-servers');
    const bare = unmark(frame);
    const unread = readHarnessDialogFrame(bare);

    should(unread?.cursorRead).be.false();
    should(unread?.dialog.kind).equal('mcp-servers');
    should(unread?.dialog.selected).be.undefined();
    should(unread?.names).containEql(parseHarnessDialog(frame)?.id);
    should(parseHarnessDialog(bare)).be.undefined();
    should(paneBlockingDialog(bare)).be.undefined();
  });

  it('reads no dialog from a key-hint footer with nothing above it to be a list', () => {
    const footer = '  Enter to confirm · Esc to cancel';

    should([readHarnessDialogFrame(footer), readHarnessDialogFrame(`\n\n${footer}`)]).deepEqual([undefined, undefined]);
  });

  it('still reads nothing from an unnumbered, markerless list whose header names no dialog', () => {
    const frame = [RULE, '  Pick one', '', '    A', '    B', '', '  Enter to confirm · Esc to cancel'].join('\n');

    should(readHarnessDialogFrame(frame)).be.undefined();
  });
});

describe('a notice with no rows to choose (Claude in Chrome, 2.1.327)', () => {
  const NOTICE = fixture('claude-2.1.327-chrome-notice');

  const EDITOR_FRAME = [RULE, '  Edit settings', '', '  ❯', '', '  Enter to continue · Esc to close'].join('\n');
  const HELP_FRAME = [
    RULE,
    '  Keyboard help',
    '',
    '  Press / for commands.',
    '❯',
    '',
    '  Enter to continue · Esc to close',
  ].join('\n');
  const SPOOF_FRAME = [
    RULE,
    '  Claude in Chrome',
    '',
    '  Some prose.',
    '  ❯',
    '',
    '  Enter to continue · Esc to close',
  ].join('\n');

  it('reads nothing from an editor or help frame that only borrows the footer (a bare composer chevron is no notice)', () => {
    should([EDITOR_FRAME, HELP_FRAME, SPOOF_FRAME].map(frame => readHarnessDialogFrame(frame))).deepEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('is a dialog with no options and no selected row, and Esc is its only answer', () => {
    const read = readHarnessDialogFrame(NOTICE);

    should(read?.cursorRead).be.true();
    should(read?.dialog.options).eql([]);
    should(read?.dialog.selected).be.undefined();
    should(read?.dialog.escape).equal('close');
    should(paneBlockingDialog(NOTICE)).equal('Harness dialog — Claude in Chrome');
  });

  it('keeps one id however the frame is drawn around it', () => {
    const lower = parseHarnessDialog(`${NOTICE}\n`.replaceAll('\n', '\r\n'));

    should(lower?.id).equal(parsed('claude-2.1.327-chrome-notice').id);
  });

  it('reads nothing from the idle composer, whatever line ends the frame', () => {
    const idle = ['● Done.', '', RULE, '❯ ', RULE, '  Enter to continue · Esc to close'].join('\n');

    should(readHarnessDialogFrame(idle)).be.undefined();
  });

  it('reads nothing from a title with no paragraph under it, or a footer that is not Enter to continue', () => {
    const bare = [RULE, '  Claude in Chrome', '', '  Enter to continue · Esc to close'].join('\n');
    const confirm = [RULE, '  Claude in Chrome', '', '  Some prose.', '', '  Enter to confirm · Esc to cancel'].join(
      '\n',
    );

    should([readHarnessDialogFrame(bare), readHarnessDialogFrame(confirm)]).deepEqual([undefined, undefined]);
  });
});

describe('the login-ended line (Claude Code 2.1.327 wording, read off real dead-login panes)', () => {
  const COMPOSER = [
    RULE,
    '❯ ',
    RULE,
    '  👤 dev │ 🤖 Sonnet 5.5 │ 📂 project',
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
  ];
  const frameOf = (...above: string[]): string => [...above, ...COMPOSER].join('\n');
  const kindOf = (frame: string): string | undefined => parseHarnessDialog(frame)?.kind;

  it('reads the real dead-login frames as login-ended, with no option and nothing selected', () => {
    for (const name of ['claude-login-ended-time-limit', 'claude-login-ended-repeated']) {
      const frame = readFileSync(join(LOGIN_ENDED, `${name}.txt`), 'utf8');
      const read = readHarnessDialogFrame(frame);
      should({ name, kind: read?.dialog.kind, cursorRead: read?.cursorRead }).eql({
        name,
        kind: 'login-ended',
        cursorRead: true,
      });
      should(read?.dialog.options).eql([]);
      should(read?.dialog.selected).be.undefined();
      should(paneBlockingDialog(frame)).equal('Harness dialog — Login reached its time limit · Please run /login');
    }
  });

  it('reads the seven real Claude Code 2.1.327 constants, wrapped or not, in any letter case', () => {
    const wordings = [
      '● Login reached its time limit · Please run /login',
      '● Login expired · Please run /login',
      '● OAuth token revoked · Please run /login',
      '● Not logged in · Please run /login',
      '● Authentication required · Sign in again to continue',
      '● Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile',
      '● Failed to authenticate: this login reached its time limit · Sign in again to continue',
    ];
    should(wordings.map(line => kindOf(frameOf('', line, '')))).deepEqual(wordings.map(() => 'login-ended'));
    should(kindOf(frameOf('', '● Login reached its time limit · Please run', '  /login', ''))).equal('login-ended');
    should(kindOf(frameOf('', '● LOGIN EXPIRED · PLEASE RUN /LOGIN', ''))).equal('login-ended');
  });

  it('reads nothing from a bare form or a tail-less / punctuated near-miss that is no real constant', () => {
    const bare = [
      '● Login expired',
      '● Login expired.',
      '● OAuth token revoked',
      '● Please run /login',
      '● Login reached its time limit',
      '● Login expired · Please run /login.',
    ];
    should(bare.map(line => kindOf(frameOf('', line, '')))).deepEqual(bare.map(() => undefined));
  });

  it('keeps one id however many times the line repeats, and a different id for a different wording', () => {
    const once = parseHarnessDialog(frameOf('', '● Login expired · Please run /login'));
    const twice = parseHarnessDialog(
      frameOf('● Login expired · Please run /login', '', '● Login expired · Please run /login'),
    );
    const other = parseHarnessDialog(frameOf('', '● OAuth token revoked · Please run /login'));

    should(twice?.id).equal(once?.id);
    should(other?.id).not.equal(once?.id);
    should(HarnessDialogSchema.safeParse(once).success).be.true();
  });

  it('still reads it with a draft in the composer, and with no "Not logged in" status', () => {
    const draft = [
      '● Login expired · Please run /login',
      '',
      RULE,
      '❯ Once fixed, resend your message',
      RULE,
      '  ? for shortcuts',
    ];

    should(kindOf(draft.join('\n'))).equal('login-ended');
  });

  it('reads nothing when the words are only QUOTED inside a sentence', () => {
    const quotes = [
      '● The error said "Login reached its time limit · Please run /login", so I am checking the login.',
      '● It printed Login reached its time limit · Please run /login on claude-4.',
      '● Login reached its time limit · Please run /login is what claude-4 shows; claude-acorn is healthy.',
      '● "Login reached its time limit · Please run /login"',
    ];
    should(quotes.map(line => kindOf(frameOf('', line, '')))).deepEqual(quotes.map(() => undefined));
  });

  it('reads nothing when the whole line is quoted but something was said after it', () => {
    const frame = frameOf(
      '● Login reached its time limit · Please run /login',
      '',
      '● That was the old login; the new one works.',
      '',
    );

    should(kindOf(frame)).be.undefined();
  });

  it('reads nothing when the line is a tool result or a prompt echo, not a conversation item of Claude’s own', () => {
    const result = frameOf('● Bash(cat note.txt)', '  ⎿  Login reached its time limit · Please run /login', '');
    const echo = frameOf('❯ Login reached its time limit · Please run /login', '');

    should([kindOf(result), kindOf(echo)]).deepEqual([undefined, undefined]);
  });

  it('reads nothing from the words in a pane with no composer under them', () => {
    should(kindOf('● Login reached its time limit · Please run /login')).be.undefined();
    should(
      kindOf(['● Login reached its time limit · Please run /login', '', '  some other output'].join('\n')),
    ).be.undefined();
  });

  it('reads nothing from an idle healthy composer', () => {
    should(kindOf(frameOf('● Done.', ''))).be.undefined();
  });

  it('is not shadowed by, and does not shadow, a real dialog with a footer', () => {
    should(parseHarnessDialog(fixture('claude-2.1.281-spend-limit'))?.kind).equal('usage-limit');
    should(parseHarnessDialog(fixture('claude-2.1.220-mcp-servers'))?.kind).equal('mcp-servers');
  });
});

describe('a full page with one answer, Enter to continue (Claude Code 2.1.353 auto-mode notice)', () => {
  const AT_80 = fixture('claude-2.1.353-auto-mode-notice-80');
  const AT_120 = fixture('claude-2.1.353-auto-mode-notice-120');

  const idle = ['● Done.', '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\n');
  const quoted = [
    '● The page ends with its footer, which reads:',
    '  enter to continue · esc to cancel',
    '',
    RULE,
    '❯ ',
    RULE,
    '  ? for shortcuts',
  ].join('\n');
  const footer = '  enter to continue · esc to cancel';
  const noRule = ['● It said:', '  We are changing something.', '  It needs a person.', '', footer].join('\n');
  const oneLine = [RULE, '  We are changing something.', '', footer].join('\n');
  const underComposer = [RULE, '  We are changing something.', '❯ a draft', '', footer].join('\n');
  const numbered = [RULE, '  We are changing something.', '  1. Fix it', '', footer].join('\n');
  const notWhole = [
    RULE,
    '  We are changing something.',
    '  It needs a person.',
    '',
    '  enter to continue · esc to cancel now',
  ].join('\n');

  it('is one dialog at 80 and at 120 columns: same words, same id, one answer, Continue, and Esc where the footer names it', () => {
    const read = readHarnessDialogFrame(AT_80);

    should(withoutId(read?.dialog as HarnessDialog)).deepEqual(AUTO_MODE_NOTICE);
    should(read?.cursorRead).be.true();
    should(parseHarnessDialog(AT_120)?.id).equal(parseHarnessDialog(AT_80)?.id);
    should(paneBlockingDialog(AT_80)).equal(`Harness dialog — ${AUTO_MODE_NOTICE.title}`);
    should(HarnessDialogSchema.safeParse(read?.dialog).success).be.true();
  });

  it('answers by Enter alone: its cursor is already on Continue', () => {
    should(dialogCursorMoves(parseHarnessDialog(AT_80) as HarnessDialog, 1)).eql([]);
  });

  it('a footer that only closes reads Esc as close, and one that names no Esc has none', () => {
    const close = AT_80.replace('enter to continue · esc to cancel', 'enter to continue · esc to close');
    const bare = AT_80.replace('enter to continue · esc to cancel', 'enter to continue');

    should([parseHarnessDialog(close)?.escape, parseHarnessDialog(bare)?.escape]).eql(['close', undefined]);
    should(parseHarnessDialog(bare)?.options).eql([opt(1, 'Continue')]);
  });

  it('reads nothing when a message only quotes the footer, and nothing from a frame that is not whole', () => {
    should(
      [idle, quoted, noRule, oneLine, underComposer, numbered, notWhole].map(frame => parseHarnessDialog(frame)),
    ).deepEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});

describe('a screen one of Claude’s own commands opened (2.1.327, 2.1.353)', () => {
  const PANELS = Object.keys(EXPECTED).filter(name => name.includes('-panel-'));
  const footer = '  ←/→ to switch · esc to close';

  it('is never read where the input box stands, under a heading that is not one of theirs, or by words alone', () => {
    const quoted = ['● The screen ends so:', footer, '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\n');
    const boxed = [RULE, '❯ a draft', RULE, footer].join('\n');
    const words = [RULE, '  Settings', '', '  press esc to close'].join('\n');
    const stranger = [RULE, '  Edit settings', '', footer].join('\n');
    const headless = ['  some words', '', '  enter to view · esc to close'].join('\n');

    should([quoted, boxed, words, stranger, headless].map(frame => parseHarnessDialog(frame))).deepEqual(
      Array.from({ length: 5 }, () => undefined),
    );
  });

  it('leaves Claude’s question form to its own reader', () => {
    const form = (...hints: string[]): string => [RULE, '  Which one?', '', ...hints].join('\n');

    should(parseHarnessDialog(form('  Enter to select · ↑/↓ to navigate · Esc to cancel'))).be.undefined();
    should(parseHarnessDialog(form('  Enter to select · ↑/↓ to navigate ·', '  Esc to cancel'))).be.undefined();
  });

  it('reads a footer wrapped over four rows, and no longer one', () => {
    const wrapped = (rows: number): string =>
      [RULE, '  Settings', '', ...Array.from({ length: rows - 1 }, () => '  ←/→ to switch ·'), '  esc to close'].join(
        '\n',
      );

    should(parseHarnessDialog(wrapped(4))?.title).equal('Settings');
    should(parseHarnessDialog(wrapped(5))).be.undefined();
  });

  it('offers no row to pick, however the screen lights one, but the ways to sign in', () => {
    should(PANELS.length).equal(9);
    for (const name of PANELS) should(readHarnessDialogFrame(fixture(name))?.cursorRead).be.true();
    const rows = PANELS.filter(name => parsed(name).options.length > 0);
    should(rows).deepEqual(['claude-2.1.353-panel-login-80']);
  });
});
