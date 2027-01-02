import { describe, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type HarnessDialog,
  type HarnessDialogOption,
  HarnessDialogSchema,
} from '../../../../daemon/lib/protocol/harness-dialog.ts';
import should from 'should';
import {
  DIALOG_KEYS,
  dialogCursorMoves,
  paneBlockingDialog,
  paneShowsCommandPanel,
  parseHarnessDialog,
  readDialogFrame,
} from '../../../../daemon/lib/tmux/harness-dialog.ts';
import { idlePromptShown, promptIsReady } from '../../../../daemon/lib/tmux/pane.ts';
import { paneShowsOpenPicker } from '../../../../daemon/lib/tmux/picker-screen.ts';

/**
 * The harness's own dialog a pane is parked on, read off real captured frames.
 *
 * The fixtures are frames of Codex 0.145.0 / 0.156.1 / 0.163.0 and Claude Code 2.1.220 / 2.1.281 as they were
 * drawn; the synthetic frames below reach the branches no fixture happens to take.
 */

const DIALOGS = join(import.meta.dir, '../../../fixtures/harness-dialogs');
const PERMISSIONS = join(import.meta.dir, '../../../fixtures/permission-prompts');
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
  harness: 'claude',
  kind: 'other',
  title: "We're changing auto mode to no longer charge for classifier requests in Claude Code.",
  body: "However, this session isn't eligible because your requests go through api.deepseek.com, which isn't compatible with this update. Auto mode works for now, and its classifier requests are billed as before. These classifier requests will end by February 16, 2027. After that, in sessions like this one, actions that need a check ask you first or don't run. Auto mode will need a Claude model. Otherwise, use another permission mode. To fix it and access the new version of auto mode, ask your gateway to implement: https://code.claude.com/docs/en/auto-mode-classifier-billing",
  options: [opt(1, 'Continue')],
  escape: 'cancel',
  selected: 1,
};

const HOOKS_BODY = (count: string): string => `${count}\nHooks can run outside the sandbox after you trust them.`;
const HOOKS_OPTIONS = [
  opt(1, 'Review hooks'),
  opt(2, 'Trust all and continue', true),
  opt(3, "Continue without trusting (hooks won't run)"),
];
const SIGN_IN_OPTIONS = [
  opt(1, 'Sign in with ChatGPT', false, 'Usage included with Plus, Pro, Business, and Enterprise plans'),
  opt(2, 'Sign in with Device Code', false, 'Sign in from another device with a one-time code'),
  opt(3, 'Provide your own API key', false, 'Pay for what you use'),
];
const SIGN_IN_TITLE = "Welcome to Codex, OpenAI's command-line coding agent";
const SIGN_IN_BODY =
  'Sign in with ChatGPT to use Codex as part of your paid plan\nor connect an API key for usage-based billing';
const UPDATE_OPTIONS = [
  opt(1, 'Update now (runs `npm install -g @openai/codex`)'),
  opt(2, 'Skip'),
  opt(3, 'Skip until next version'),
];
const RELEASE_NOTES = 'Release notes: https://github.com/openai/codex/releases/latest';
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

const FOLDER_TRUST_BODY = [
  'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings',
  'can run code automatically, even without a model request. Continue only if you trust these files. Your trust',
  'decision will be saved.',
].join('\n');
const FOLDER_TRUST_OPTIONS = [opt(1, 'Trust and continue', true), opt(2, 'Back to Agent Command Center')];

const EXPECTED: Readonly<Record<string, Shape>> = {
  'claude-2.1.220-mcp-servers': {
    harness: 'claude',
    kind: 'mcp-servers',
    title: 'New MCP server found in this project: docs',
    body: MCP_BODY,
    options: MCP_OPTIONS,
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.281-mcp-servers': {
    harness: 'claude',
    kind: 'mcp-servers',
    title: 'New MCP server found in this project: docs',
    body: MCP_BODY,
    options: MCP_OPTIONS,
    escape: 'cancel',
    selected: 3,
  },
  'claude-2.1.220-settings-error': {
    harness: 'claude',
    kind: 'settings-error',
    title: 'Settings Error',
    body: SETTINGS_BODY,
    options: SETTINGS_OPTIONS,
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.281-settings-error': {
    harness: 'claude',
    kind: 'settings-error',
    title: 'Settings Error',
    body: SETTINGS_BODY,
    options: SETTINGS_OPTIONS,
    escape: 'cancel',
    selected: 1,
  },
  'claude-2.1.281-spend-limit': {
    harness: 'claude',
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
  'codex-0.145.0-hooks-review': {
    harness: 'codex',
    kind: 'hooks-review',
    title: 'Hooks need review',
    body: HOOKS_BODY('1 hook is new or changed.'),
    options: HOOKS_OPTIONS,
    escape: 'go back',
    selected: 1,
  },
  'codex-0.145.0-sign-in': {
    harness: 'codex',
    kind: 'sign-in',
    title: SIGN_IN_TITLE,
    body: SIGN_IN_BODY,
    options: SIGN_IN_OPTIONS,
    selected: 1,
  },
  'codex-0.145.0-update': {
    harness: 'codex',
    kind: 'update',
    title: '✨\u200aUpdate available! 0.145.0 -> 0.999.0',
    body: RELEASE_NOTES,
    options: UPDATE_OPTIONS,
    selected: 1,
  },
  'codex-0.156.1-hooks-list': {
    harness: 'codex',
    kind: 'hooks-list',
    title: 'Hooks',
    body: '⚠ 2 hooks need review before they can run.',
    options: [],
    escape: 'close',
  },
  'codex-0.156.1-hooks-review': {
    harness: 'codex',
    kind: 'hooks-review',
    title: 'Hooks need review',
    body: HOOKS_BODY('1 hook is new or changed.'),
    options: HOOKS_OPTIONS,
    escape: 'skip',
    selected: 1,
  },
  'codex-0.156.1-hooks-review-moved': {
    harness: 'codex',
    kind: 'hooks-review',
    title: 'Hooks need review',
    body: HOOKS_BODY('1 hook is new or changed.'),
    options: HOOKS_OPTIONS,
    escape: 'skip',
    selected: 2,
  },
  'codex-0.156.1-hooks-review-two': {
    harness: 'codex',
    kind: 'hooks-review',
    title: 'Hooks need review',
    body: HOOKS_BODY('2 hooks are new or changed.'),
    options: HOOKS_OPTIONS,
    escape: 'skip',
    selected: 1,
  },
  'codex-0.156.1-sign-in': {
    harness: 'codex',
    kind: 'sign-in',
    title: SIGN_IN_TITLE,
    body: SIGN_IN_BODY,
    options: SIGN_IN_OPTIONS,
    selected: 1,
  },
  'codex-0.156.1-update': {
    harness: 'codex',
    kind: 'update',
    title: 'Update available · 0.156.1 → 0.999.0',
    body: RELEASE_NOTES,
    options: UPDATE_OPTIONS,
    escape: 'skip',
    selected: 1,
  },
  // Reconstructed from the dialog the daemon stored for the 13 Codex limit hits (title, body, options and
  // cursor are the stored values); the footer wording is the one that yields its recorded `back` escape.
  'codex-usage-limit-increase': {
    harness: 'codex',
    kind: 'usage-limit',
    title: 'Usage limit reached',
    body: 'Request a limit increase from your owner to continue using codex. Request\nincrease?',
    options: [opt(1, 'Yes (y)'), opt(2, 'No (default) (n)')],
    escape: 'back',
    selected: 2,
  },
  // 0.164 asks it at startup when the configured model has a successor; Ferretry reads it as a generic dialog.
  'codex-0.164.0-model-successor': {
    harness: 'codex',
    kind: 'other',
    title: 'Meet GPT-6 Sol',
    body: [
      'Our latest Sol is more intelligent and more efficient so your usage limits go further. This',
      'model is a great daily driver for complex tasks, especially coding.',
    ].join('\n'),
    options: [opt(1, 'Try new model'), opt(2, 'Use existing model')],
    escape: 'confirm',
    selected: 1,
  },
  'codex-0.163.0-directory-trust': {
    harness: 'codex',
    kind: 'directory-trust',
    title: 'Folder access',
    body: `/home/dev/project\n${FOLDER_TRUST_BODY}`,
    options: FOLDER_TRUST_OPTIONS,
    escape: 'back',
    selected: 1,
  },
  'codex-0.163.0-directory-trust-subdirectory': {
    harness: 'codex',
    kind: 'directory-trust',
    title: 'Folder access',
    body: [
      '/home/dev/project/sub',
      'Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:',
      '/home/dev/project',
      FOLDER_TRUST_BODY,
    ].join('\n'),
    options: FOLDER_TRUST_OPTIONS,
    escape: 'back',
    selected: 1,
  },
  'codex-0.163.0-directory-restricted': {
    harness: 'codex',
    kind: 'directory-trust',
    title: 'Folder access',
    body: [
      '/home/dev/scratch',
      'Config, hooks, and exec policies from untrusted folders stay disabled. Trusted project folders can still contribute',
      'settings. Skills still load, and tools follow your permission settings. Opening will not change saved trust.',
    ].join('\n'),
    // Opening restricted changes no saved trust, so neither row grants any.
    options: [opt(1, 'Open restricted'), opt(2, 'Back to Agent Command Center')],
    escape: 'back',
    selected: 1,
  },
  'claude-2.1.327-directory-trust': {
    harness: 'claude',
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
    harness: 'claude',
    kind: 'other',
    title: 'Detected a custom API key in your environment',
    body: 'ANTHROPIC_API_KEY: sk-ant-...FAKEFAKEFAKEFAKEFAKE\nDo you want to use this API key?',
    options: [opt(1, 'Yes'), opt(2, 'No (recommended)')],
    escape: 'cancel',
    selected: 2,
  },
  'claude-2.1.327-bypass-warning': {
    harness: 'claude',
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
    harness: 'claude',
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
  'claude-2.1.353-panel-cost-80': { harness: 'claude', kind: 'other', title: 'Settings', options: [], escape: 'close' },
  'claude-2.1.353-panel-mcp-80': {
    harness: 'claude',
    kind: 'other',
    title: 'MCP servers',
    options: [],
    escape: 'close',
  },
  'claude-2.1.353-panel-model-80': {
    harness: 'claude',
    kind: 'other',
    title: 'Select model',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.353-panel-rewind-80': {
    harness: 'claude',
    kind: 'other',
    title: 'Rewind',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.327-panel-model-60': {
    harness: 'claude',
    kind: 'other',
    title: 'A screen of Claude Code',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.327-panel-rewind-80': {
    harness: 'claude',
    kind: 'other',
    title: 'Rewind',
    options: [],
    escape: 'cancel',
  },
  'claude-2.1.353-panel-tasks-80': {
    harness: 'claude',
    kind: 'other',
    title: 'Background',
    options: [],
    escape: 'close',
  },
  'claude-2.1.353-panel-add-dir-80': {
    harness: 'claude',
    kind: 'other',
    title: 'Add directory to workspace',
    options: [],
    escape: 'cancel',
  },
  // The one whose rows are answers.
  'claude-2.1.353-panel-login-80': {
    harness: 'claude',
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
  'codex-0.170.0-sign-in': {
    harness: 'codex',
    kind: 'sign-in',
    title: SIGN_IN_TITLE,
    body: 'Choose how you want to use Codex.',
    options: [
      opt(1, 'Sign in with ChatGPT', false, 'Usage included with Plus, Pro, Business, and Enterprise plans'),
      opt(2, 'Sign in with Device Code', false, 'Sign in from another device with a one-time code'),
      opt(3, 'Sign in another way', false, 'Use an API key or another provider'),
    ],
    selected: 1,
  },
  'codex-0.170.0-directory-trust': {
    harness: 'codex',
    kind: 'directory-trust',
    title: 'Folder access',
    body: [
      '/home/dev/project',
      'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder',
      'settings can run code automatically, even without a model request. Continue only if you trust these files.',
      'Your trust decision will be saved.',
    ].join('\n'),
    options: [opt(1, 'Trust and continue', true), opt(2, 'Back to Agent Command Center')],
    escape: 'back',
    selected: 1,
  },
  'codex-0.170.0-hooks-review': {
    harness: 'codex',
    kind: 'hooks-review',
    title: 'Hooks need review',
    body: HOOKS_BODY('1 hook is new or changed.'),
    options: HOOKS_OPTIONS,
    escape: 'skip',
    selected: 1,
  },
};

const parsed = (name: string): HarnessDialog => {
  const dialog = parseHarnessDialog(fixture(name));
  if (dialog === undefined) throw new Error(`${name} did not parse`);
  return dialog;
};

const withoutId = ({ id: _id, ...rest }: HarnessDialog): Shape => rest;

/** A Codex-shaped dialog drawn by hand: a title, a body, then the rows with the cursor on `cursor`. */
const codexFrame = (
  title: string,
  rows: readonly string[],
  cursor = 0,
  footer = 'enter confirm · esc skip',
  body: readonly string[] = [],
): string =>
  [
    '',
    `  ${title}`,
    ...body.map(line => `  ${line}`),
    '',
    ...rows.map((row, index) => `${index === cursor ? '›' : ' '} ${index + 1}. ${row}`),
    '',
    `  ${footer}`,
  ].join('\n');

describe('parseHarnessDialog — real captured panes', () => {
  it('has an expectation for every fixture, and no fixture is left unread', () => {
    // Arrange
    const onDisk = readdirSync(DIALOGS)
      .map(file => file.replace(/\.txt$/u, ''))
      .sort();

    // Act
    const actual = Object.keys(EXPECTED).sort();

    // Assert
    should(actual).deepEqual(onDisk);
  });

  for (const name of Object.keys(EXPECTED)) {
    it(`reads ${name} exactly`, () => {
      // Act
      const actual = parsed(name);

      // Assert
      should(withoutId(actual)).deepEqual(EXPECTED[name] as Shape);
      should(HarnessDialogSchema.safeParse(actual).success).be.true();
    });
  }

  it('reads an unchanged fixture as the same dialog, run after run', () => {
    // Act
    const [first, second] = [parsed('codex-0.156.1-hooks-review'), parsed('codex-0.156.1-hooks-review')];

    // Assert
    should(first).deepEqual(second);
    should(first.id).match(/^[0-9a-f]{16}$/u);
  });

  it('keeps the id when only the cursor moves, and follows the cursor in `selected`', () => {
    // Act
    const [still, moved] = [parsed('codex-0.156.1-hooks-review'), parsed('codex-0.156.1-hooks-review-moved')];

    // Assert
    should({ same: moved.id === still.id, still: still.selected, moved: moved.selected }).deepEqual({
      same: true,
      still: 1,
      moved: 2,
    });
  });

  it('gives another id to another dialog', () => {
    // Act
    const ids = [
      'codex-0.156.1-hooks-review',
      'codex-0.156.1-hooks-review-two',
      'codex-0.145.0-hooks-review',
      'codex-0.156.1-update',
      'codex-0.156.1-sign-in',
      'codex-0.156.1-hooks-list',
      'claude-2.1.220-mcp-servers',
      'claude-2.1.220-settings-error',
    ].map(name => parsed(name).id);

    // Assert
    should(new Set(ids).size).equal(ids.length);
  });

  it('reads the same dialog across harness versions when only the cursor differs', () => {
    // Act
    const [old, current] = [parsed('claude-2.1.220-mcp-servers'), parsed('claude-2.1.281-mcp-servers')];

    // Assert — 2.1.281 draws no digits and parks on row 3; what a person decides on is unchanged.
    should({ same: old.id === current.id, old: old.selected, current: current.selected }).deepEqual({
      same: true,
      old: 1,
      current: 3,
    });
  });

  it('names the footer’s word for Esc per version, and none where the footer has no Esc', () => {
    // Act
    const actual = [
      'codex-0.145.0-hooks-review',
      'codex-0.156.1-hooks-review',
      'codex-0.156.1-update',
      'codex-0.145.0-update',
      'claude-2.1.281-settings-error',
      'codex-0.156.1-hooks-list',
    ].map(name => parsed(name).escape);

    // Assert
    should(actual).deepEqual(['go back', 'skip', 'skip', undefined, 'cancel', 'close']);
  });

  it('reads a CRLF frame the same as an LF one', () => {
    // Act
    const actual = parseHarnessDialog(fixture('codex-0.156.1-update').replaceAll('\n', '\r\n'));

    // Assert
    should(actual).deepEqual(parsed('codex-0.156.1-update'));
  });
});

describe('parseHarnessDialog — what is not a dialog', () => {
  it('reads no dialog off any tool-permission prompt, which has its own path', () => {
    // Act
    const actual = Object.fromEntries(
      readdirSync(PERMISSIONS).map(file => [file, parseHarnessDialog(readFileSync(join(PERMISSIONS, file), 'utf8'))]),
    );

    // Assert
    should(Object.values(actual).filter(dialog => dialog !== undefined)).deepEqual([]);
    should(Object.keys(actual).length).be.above(10);
  });

  it('reads no dialog off an idle Claude or Codex frame', () => {
    // Arrange
    const claude = ['● Done.', '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\n');
    const codex = ['• Done.', '', '› Ask Codex to do anything', '', '  gpt-5.1-codex · 98% context left'].join('\n');

    // Act
    const actual = [parseHarnessDialog(claude), parseHarnessDialog(codex), parseHarnessDialog('')];

    // Assert
    should(actual).deepEqual([undefined, undefined, undefined]);
  });

  it('reads no dialog off agent output with a numbered list and a composer below it', () => {
    // Arrange
    const frame = [
      'Here are the options I found:',
      '',
      '› 1. use the cache',
      '  2. skip the cache',
      '',
      '› ',
      '  enter send · esc interrupt',
    ].join('\n');

    // Act
    const actual = parseHarnessDialog(frame);

    // Assert — the rows are the agent's prose; the composer below makes the footer not a dialog's.
    should(actual).be.undefined();
  });

  it('reads no dialog when the key-hint footer is not the last line', () => {
    // Arrange
    const frame = `${codexFrame('Hooks need review', ['Review hooks', 'Trust all and continue'])}\n\n› `;

    // Act
    const actual = parseHarnessDialog(frame);

    // Assert
    should(actual).be.undefined();
  });

  it('reads no dialog from a footer that names neither Enter nor Esc', () => {
    // Act
    const actual = parseHarnessDialog(
      codexFrame('Hooks need review', ['Review hooks', 'Trust all'], 0, 'tab to continue'),
    );

    // Assert
    should(actual).be.undefined();
  });

  it('reads no dialog from a list with no cursor on any row', () => {
    // Arrange
    const frame = ['  Pick one', '', '  1. First', '  2. Second', '', '  enter confirm · esc skip'].join('\n');

    // Act
    const actual = parseHarnessDialog(frame);

    // Assert
    should(actual).be.undefined();
  });

  it('reads no dialog from more than nine rows', () => {
    // Arrange
    const rows = Array.from({ length: 10 }, (_, index) => `Choice ${index}`);
    const frame = ['  Pick one', '', ...rows.map((row, index) => `${index === 0 ? '›' : ' '} ${row}`)];

    // Act
    const actual = parseHarnessDialog([...frame, '', '  enter confirm · esc skip'].join('\n'));

    // Assert — unnumbered rows, so the cap is the row count itself.
    should(actual).be.undefined();
  });

  it('reads no dialog from a frame with no header above its rows', () => {
    // Arrange
    const frame = ['› 1. Review hooks', '  2. Trust all and continue', '', '  enter confirm · esc skip'].join('\n');

    // Act
    const actual = parseHarnessDialog(frame);

    // Assert
    should(actual).be.undefined();
  });

  it('reads no dialog when something other than a row or its description sits between the cursor and the footer', () => {
    // Arrange
    const frame = ['  Pick one', '', '› 1. First', 'unrelated output at the margin', '', '  enter confirm'].join('\n');

    // Act
    const actual = parseHarnessDialog(frame);

    // Assert
    should(actual).be.undefined();
  });

  it('reads the hook list only under its own title and warning', () => {
    // Arrange
    const noTitle = ['  Lifecycle hooks from config', '', '  t trust all · enter review · esc close'].join('\n');
    const unrelated = ['  Settings', '  Lifecycle hooks from config and enabled plugins.', '', '  esc close'].join(
      '\n',
    );

    // Act
    const actual = [parseHarnessDialog(noTitle), parseHarnessDialog(unrelated)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });
});

describe('parseHarnessDialog — shapes no fixture draws', () => {
  it('reads a hook list with no warning line as a dialog with no body', () => {
    // Arrange
    const frame = [
      '  Hooks',
      '  Lifecycle hooks from config and enabled plugins.',
      '',
      '  Event          Installed',
      '',
      '  t trust all · enter review · esc close',
    ].join('\n');

    // Act
    const actual = parseHarnessDialog(frame);

    // Assert
    should(actual).containEql({ kind: 'hooks-list', title: 'Hooks', options: [], escape: 'close' });
    should(actual).not.have.property('body');
  });

  it('reads an unnamed screen of the same shape as `other`, titled by its first header line', () => {
    // Arrange
    const frame = codexFrame('Pick a flavour', ['Vanilla', 'Chocolate'], 1, 'enter confirm · esc to go back', [
      'Something to know first.',
    ]);

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should(withoutId(actual)).deepEqual({
      harness: 'codex',
      kind: 'other',
      title: 'Pick a flavour',
      body: 'Something to know first.',
      options: [opt(1, 'Vanilla'), opt(2, 'Chocolate')],
      escape: 'go back',
      selected: 2,
    });
  });

  it('reads an unnamed dialog with no body and no Esc, taking `>` as a Codex cursor', () => {
    // Arrange
    const frame = ['  Pick a flavour', '', '> 1. Vanilla', '  2. Chocolate', '', '  Press enter to continue'].join(
      '\n',
    );

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should(actual.harness).equal('codex');
    should(actual).not.have.property('body');
    should(actual).not.have.property('escape');
  });

  it('reads a Claude dialog by its ❯ cursor and its full-width rule', () => {
    // Arrange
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

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should(withoutId(actual)).deepEqual({
      harness: 'claude',
      kind: 'other',
      title: 'Pick a flavour',
      body: 'Only one is mild.',
      options: [opt(1, 'Vanilla'), opt(2, 'Chocolate')],
      escape: 'cancel',
      selected: 1,
    });
  });

  it('stops a ruleless header at a box edge', () => {
    // Arrange
    const frame = [
      '╭──────────────╮',
      '│ banner above │',
      '  Pick a flavour',
      '',
      '› 1. Vanilla',
      '  2. Chocolate',
      '',
      '  enter confirm',
    ].join('\n');

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should(actual.title).equal('Pick a flavour');
    should(actual).not.have.property('body');
  });

  it('stops a ruleless header at two blank lines in a row', () => {
    // Arrange
    const frame = [
      '  stale output above',
      '',
      '',
      '  Pick a flavour',
      '  One line of body.',
      '',
      '› 1. Vanilla',
      '  2. Chocolate',
      '',
      '  enter confirm',
    ].join('\n');

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should({ title: actual.title, body: actual.body }).deepEqual({
      title: 'Pick a flavour',
      body: 'One line of body.',
    });
  });

  it('keeps a header’s single blank lines and caps it at sixteen lines', () => {
    // Arrange
    const header = Array.from({ length: 20 }, (_, index) => `  line ${index + 1}`);
    const frame = [...header, '', '› 1. Vanilla', '  2. Chocolate', '', '  enter confirm'].join('\n');

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert — the nearest sixteen lines to the rows survive; the title is the first of those.
    should(actual.title).equal('line 5');
    should((actual.body as string).split('\n').at(-1)).equal('line 20');
  });

  it('ignores a rule too far above the rows to be the dialog’s', () => {
    // Arrange
    const filler = Array.from({ length: 32 }, () => '  filler');
    const frame = [
      RULE,
      ...filler,
      '',
      '',
      '  Pick a flavour',
      '› 1. Vanilla',
      '  2. Chocolate',
      '',
      '  enter confirm',
    ];

    // Act
    const actual = parseHarnessDialog(frame.join('\n')) as HarnessDialog;

    // Assert — the rule is out of reach, so the header ends at the two blank lines above the title.
    should(actual.title).equal('Pick a flavour');
  });

  it('reads blank-separated rows with descriptions under them', () => {
    // Act
    const actual = parsed('codex-0.156.1-sign-in');

    // Assert
    should(actual.options.map(option => option.detail !== undefined)).deepEqual([true, true, true]);
  });

  it('joins a row’s several description lines', () => {
    // Arrange
    const frame = [
      '  Pick a plan',
      '',
      '> 1. Basic',
      '     Cheap.',
      '     Slow.',
      '  2. Pro',
      '',
      '  Press enter to continue',
    ].join('\n');

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should(actual.options[0]?.detail).equal('Cheap. Slow.');
  });

  it('reads unnumbered rows by the column the cursor row starts its label at', () => {
    // Act
    const actual = parsed('claude-2.1.281-mcp-servers');

    // Assert
    should(actual.options.map(option => option.number)).deepEqual([1, 2, 3]);
    should(actual.selected).equal(3);
  });

  it('clips every long value to its limit, ending in an ellipsis', () => {
    // Arrange
    const long = (length: number): string => 'x'.repeat(length);
    const frame = codexFrame(long(400), [long(400), 'Short'], 0, 'enter confirm', [long(1500)]);

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should({
      title: actual.title.length,
      body: actual.body?.length,
      label: actual.options[0]?.label.length,
    }).deepEqual({ title: 300, body: 1200, label: 300 });
    should([actual.title.endsWith('…'), actual.body?.endsWith('…'), actual.options[0]?.label.endsWith('…')]).deepEqual([
      true,
      true,
      true,
    ]);
    should(HarnessDialogSchema.safeParse(actual).success).be.true();
  });

  it('clips a long description to its limit', () => {
    // Arrange
    const frame = [
      '  Pick a plan',
      '',
      '> 1. Basic',
      `     ${'y'.repeat(400)}`,
      '  2. Pro',
      '',
      '  Press enter to continue',
    ];

    // Act
    const actual = parseHarnessDialog(frame.join('\n')) as HarnessDialog;

    // Assert
    should(actual.options[0]?.detail?.length).equal(300);
  });
});

describe('parseHarnessDialog — what choosing a row grants', () => {
  const grants = (frame: string): boolean[] =>
    (parseHarnessDialog(frame) as HarnessDialog).options.map(option => option.grantsTrust);

  it('marks the directory-trust dialog’s yes, and not its no', () => {
    // Arrange
    const frame = codexFrame(
      'Do you trust the contents of this directory?',
      ['Yes, continue', 'No, quit'],
      0,
      'Press enter to continue',
    );

    // Act
    const actual = parseHarnessDialog(frame) as HarnessDialog;

    // Assert
    should(actual.kind).equal('directory-trust');
    should(grants(frame)).deepEqual([true, false]);
  });

  it('marks a generic row that says it trusts, unless it says it does not', () => {
    // Arrange
    const frame = codexFrame('Something new', [
      'Trust this folder',
      'Don’t trust this folder',
      "Don't trust it",
      'Trust without the sandbox',
      'No, trust nothing',
      'Do not trust',
      'Continue',
    ]);

    // Act
    const actual = grants(frame);

    // Assert
    should(actual).deepEqual([true, false, false, false, false, false, false]);
  });

  it('marks only the MCP choices that use the server', () => {
    // Act
    const actual = parsed('claude-2.1.220-mcp-servers').options.map(option => option.grantsTrust);

    // Assert
    should(actual).deepEqual([true, true, false]);
  });
});

describe('dialogCursorMoves', () => {
  const hooks = (): HarnessDialog => parsed('codex-0.156.1-hooks-review');

  it('moves down by the distance to a row below the cursor', () => {
    // Act
    const actual = [dialogCursorMoves(hooks(), 2), dialogCursorMoves(hooks(), 3)];

    // Assert
    should(actual).deepEqual([DIALOG_KEYS.down, DIALOG_KEYS.down.repeat(2)]);
  });

  it('moves up by the distance to a row above the cursor', () => {
    // Act
    const actual = dialogCursorMoves(parsed('claude-2.1.281-mcp-servers'), 1);

    // Assert
    should(actual).equal(DIALOG_KEYS.up.repeat(2));
  });

  it('moves nowhere when the cursor is already on the row', () => {
    // Act
    const actual = dialogCursorMoves(hooks(), 1);

    // Assert
    should(actual).equal('');
  });

  it('answers nothing for a row the dialog does not list', () => {
    // Act
    const actual = [dialogCursorMoves(hooks(), 4), dialogCursorMoves(hooks(), 0)];

    // Assert
    should(actual).deepEqual([undefined, undefined]);
  });

  it('answers nothing for a dialog with no cursor', () => {
    // Act
    const actual = dialogCursorMoves(parsed('codex-0.156.1-hooks-list'), 1);

    // Assert
    should(actual).be.undefined();
  });

  it('sends the bytes a terminal sends for each key', () => {
    // Assert
    should(DIALOG_KEYS).deepEqual({ up: '\u001b[A', down: '\u001b[B', enter: '\r', escape: '\u001b' });
  });
});

describe('paneBlockingDialog', () => {
  it('says nothing when the pane shows no dialog', () => {
    // Assert
    should(paneBlockingDialog('> ')).be.undefined();
  });

  it('names the dialog by its title', () => {
    // Act
    const actual = paneBlockingDialog(fixture('codex-0.156.1-hooks-review'));

    // Assert
    should(actual).equal('Harness dialog — Hooks need review');
  });

  it('clips the line at 200 characters', () => {
    // Arrange
    const frame = codexFrame('t'.repeat(290), ['Vanilla', 'Chocolate']);

    // Act
    const actual = paneBlockingDialog(frame) as string;

    // Assert
    should(actual.length).equal(200);
    should(actual.endsWith('…')).be.true();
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

describe('parseHarnessDialog — a notice with no rows to choose (Claude in Chrome, 2.1.327)', () => {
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
    should([EDITOR_FRAME, HELP_FRAME, SPOOF_FRAME].map(frame => parseHarnessDialog(frame))).deepEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
  it('reads it with no options and Esc as the way out, and the idle composer as nothing', () => {
    const idle = ['● Done.', '', RULE, '❯ ', RULE, '  Enter to continue · Esc to close'].join('\n');

    should(parseHarnessDialog(fixture('claude-2.1.327-chrome-notice'))).containEql({
      kind: 'other',
      title: 'Claude in Chrome',
      options: [],
      escape: 'close',
    });
    should(parseHarnessDialog(idle)).be.undefined();
  });
});

describe('the reading a caller acts on for one frame (readDialogFrame)', () => {
  const FOOTER = '  Enter to continue · Esc to close';
  // A separator inside a selected row's details: a line scan loses the row; the reader keeps it.
  const trap = [
    RULE,
    '  Other dialog',
    '',
    '  ❯ 1. Keep this dialog open',
    '       ---',
    '       Claude in Chrome',
    '',
    FOOTER,
  ].join('\n');

  it('gives the title, the row count and the footer line of the very frame', () => {
    should(readDialogFrame(trap)).eql({
      title: 'Other dialog',
      options: 1,
      footer: 'Enter to continue · Esc to close',
    });
    should(readDialogFrame(fixture('claude-2.1.327-chrome-notice'))).eql({
      title: 'Claude in Chrome',
      options: 0,
      footer: 'Enter to continue · Esc to close',
    });
  });

  it('reads nothing from a frame that is no dialog', () => {
    should(readDialogFrame(['● Done.', '', RULE, '❯ ', RULE, '  esc to interrupt'].join('\n'))).be.undefined();
  });
});

describe('parseHarnessDialog — a full page with one answer, Enter to continue (Claude Code 2.1.353 auto-mode notice)', () => {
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

  it('is one dialog at 80 and at 120 columns, the same one: one answer, Continue, Esc to cancel', () => {
    const read = parseHarnessDialog(AT_80) as HarnessDialog;

    should({ ...read, id: undefined }).deepEqual({ ...AUTO_MODE_NOTICE, id: undefined });
    should(parseHarnessDialog(AT_120)?.id).equal(read.id);
    should(readDialogFrame(AT_80)).not.be.undefined();
    should(dialogCursorMoves(read, 1)).equal('');
  });

  it('reads nothing when a message only quotes the footer, and nothing from a frame that is not whole', () => {
    should(
      [idle, quoted, noRule, oneLine, underComposer, numbered, notWhole].map(frame => parseHarnessDialog(frame)),
    ).deepEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});

describe('a Codex list longer than its window (0.170.0, 0.180.0: a lone arrow stands above or below the rows)', () => {
  const frames = ['codex-0.170.0-long-list', 'codex-0.180.0-long-list', 'codex-0.180.0-long-list-unnumbered'];

  it('is a dialog, so the pane is no idle prompt while the list stands open', () => {
    for (const name of frames) {
      const frame = readFileSync(join(import.meta.dir, '../../../fixtures/codex-lists', `${name}.txt`), 'utf8');
      should([name, paneBlockingDialog(frame) !== undefined, promptIsReady(frame), idlePromptShown(frame)]).deepEqual([
        name,
        true,
        false,
        false,
      ]);
      // A `/model` just typed opened this list: Codex did not take it for a message.
      should([name, paneShowsOpenPicker(frame)]).deepEqual([name, true]);
      // The same rows with a status under them are scrollback above a composer, or a draft that starts with spaces.
      const closed = frame.replace('enter select · esc back', '› Ask Codex to do anything');
      should([name, paneShowsOpenPicker(closed)]).deepEqual([name, false]);
    }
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

  it('blocks the pane by its name and is no list to pick from, and another dialog is no such screen', () => {
    for (const name of PANELS) {
      const frame = fixture(name);
      should([name, paneBlockingDialog(frame) !== undefined, paneShowsCommandPanel(frame)]).deepEqual([
        name,
        true,
        true,
      ]);
      should([name, promptIsReady(frame), idlePromptShown(frame)]).deepEqual([name, false, false]);
    }
    for (const name of ['claude-2.1.353-auto-mode-notice-80', 'claude-2.1.281-mcp-servers', 'codex-0.145.0-update'])
      should([name, paneShowsCommandPanel(fixture(name))]).deepEqual([name, false]);
  });
});
