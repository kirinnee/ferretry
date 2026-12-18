import { expect, test } from 'bun:test';
import { copilotScreen, copilotStartFailure } from '../../daemon/lib/screen.ts';

test('an unrecognised screen is unreadable and working: no composer is guessed', () => {
  expect(copilotScreen.read({ visible: '> ready for input' })).toEqual({
    working: true,
    atPrompt: false,
    composer: null,
  });
});

const WAITING = { working: false, atPrompt: false, composer: null };
const RULE = '─'.repeat(80);
const BOX_TOP = `╭${'─'.repeat(78)}╮`;
const BOX_BOTTOM = `╰${'─'.repeat(78)}╯`;
/** The folder-trust dialog as a framed block at the bottom of the screen (hand-built: no recording of it exists yet). */
const dialog = (top: readonly string[], border: readonly [string, string] = [BOX_TOP, BOX_BOTTOM]): string =>
  [
    ...top,
    border[0],
    '│ Confirm folder trust │',
    '│ Do you trust the files in this folder? │',
    '│ ❯ 1. Yes   2. No │',
    border[1],
  ].join('\n');

test('the framed folder-trust dialog at the bottom is waiting for a person, never a prompt', () => {
  expect(copilotScreen.read({ visible: dialog(['GitHub Copilot']) })).toEqual(WAITING);
  // A full-width rule frame, with the footer hint the composer frame also carries below it.
  expect(
    copilotScreen.read({ visible: `${dialog(['GitHub Copilot'], [RULE, RULE])}\n ↑↓ move · enter select` }),
  ).toEqual(WAITING);
});

test('trust-dialog wording anywhere but the live bottom frame is text, not a dialog', async () => {
  // A reply quoting the dialog sits above the live composer, which stays readable.
  const lines = (await Bun.file(new URL('../fixtures/tui-1.0.121-idle.txt', import.meta.url)).text())
    .replace(/\n$/u, '')
    .split('\n');
  const quoted = [
    ...lines.slice(0, 30),
    ' Confirm folder trust',
    ' Do you trust the files in this folder?',
    ...lines.slice(32),
  ];
  expect(copilotScreen.read({ visible: quoted.join('\n'), cursorX: 2, cursorY: 37 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: '', placeholder: false, pasted: false },
  });
  // Typing the words into the framed composer is typed text, not the dialog.
  const typed = [...lines.slice(0, 37), '❯ Confirm folder trust', ...lines.slice(38)].join('\n');
  expect(
    copilotScreen.read({ visible: typed, cursorX: 2 + 'Confirm folder trust'.length, cursorY: 37 }).composer?.text,
  ).toBe('Confirm folder trust');
  // A closed dialog that scrolled up with more output below it is history too.
  expect(
    copilotScreen.read({ visible: `${dialog([])}\nthen some output\nand more output`, cursorX: 2, cursorY: 6 }),
  ).not.toEqual(WAITING);
  // Words with no frame at all are not the dialog.
  expect(copilotScreen.read({ visible: 'Confirm folder trust\nDo you trust the files in this folder?' }).working).toBe(
    true,
  );
});

test('start failures are fixed sentences that never quote the screen', () => {
  const policy = copilotStartFailure('Error: Access denied by policy settings (org acme)');
  expect(policy).toContain('Copilot policy');
  expect(policy).not.toContain('acme');
  expect(copilotStartFailure('Authentication required')).toContain('fine-grained');
  expect(copilotStartFailure('You are out of AI credits')).toContain('allowance');
  expect(copilotStartFailure('Do you trust the files in this folder?')).toContain('trust');
  expect(copilotStartFailure('hello')).toBeUndefined();
});

// Synthetic fallback shape, not a recording of a signed-in CLI; real capture waits on the owner.
test('an empty prompt at the live cursor is ready; text, stale ink, dialogs and unplaced cursors are not', () => {
  const visible = 'GitHub Copilot\n> ';
  expect(copilotScreen.read({ visible, cursorX: 2, cursorY: 1 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: '', placeholder: false, pasted: false },
  });
  // tmux capture-pane trims trailing blank cells; its live cursor still sits at input column 2.
  expect(copilotScreen.read({ visible: 'GitHub Copilot\n>', cursorX: 2, cursorY: 1 }).atPrompt).toBe(true);
  for (const screen of [
    { visible: 'GitHub Copilot\n> draft', cursorX: 2, cursorY: 1 },
    { visible, cursorX: 0, cursorY: 0 },
    { visible },
    { visible: 'Do you trust the files in this folder?\n> ', cursorX: 2, cursorY: 1 },
    { visible: 'Choose a model\n> ', cursorX: 2, cursorY: 1 },
    { visible, attributed: 'a different frame', cursorX: 2, cursorY: 1 },
  ])
    expect(copilotScreen.read(screen).atPrompt).toBe(false);
});

// The filled frame is what composer-fill reads to prove a typed task landed; same synthetic shape as the empty one.
test('a composer holding the typed task is read back with the cursor at its end', () => {
  const visible = 'GitHub Copilot\n> open the pull request';
  expect(copilotScreen.read({ visible, cursorX: 2 + 'open the pull request'.length, cursorY: 1 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: 'open the pull request', placeholder: false, pasted: false },
  });
  const wrapped = 'GitHub Copilot\n> first row\n  second row';
  expect(copilotScreen.read({ visible: wrapped, cursorX: 2 + 'second row'.length, cursorY: 2 }).composer?.text).toBe(
    'first row\nsecond row',
  );
});

test('a typed task that mentions dialog words is still a composer, but a dialog above it is not', () => {
  const task = 'allow the permission to select a model';
  expect(
    copilotScreen.read({ visible: `GitHub Copilot\n> ${task}`, cursorX: 2 + task.length, cursorY: 1 }).atPrompt,
  ).toBe(true);
  expect(copilotScreen.read({ visible: 'GitHub Copilot\nChoose a model\n> ', cursorX: 2, cursorY: 2 }).atPrompt).toBe(
    false,
  );
});

test('a filled composer whose cursor, rows below or banner do not agree is unreadable', () => {
  for (const screen of [
    { visible: 'GitHub Copilot\n> draft', cursorX: 4, cursorY: 1 },
    { visible: 'GitHub Copilot\n> draft', cursorX: 20, cursorY: 1 },
    { visible: 'GitHub Copilot\n> draft', cursorX: 7, cursorY: 0 },
    { visible: 'GitHub Copilot\n> draft\nthinking…', cursorX: 7, cursorY: 1 },
    { visible: 'Some other tool\n> draft', cursorX: 7, cursorY: 1 },
    { visible: 'GitHub Copilot\nplain output\n  indented', cursorX: 10, cursorY: 2 },
  ])
    expect(copilotScreen.read(screen)).toEqual({ working: true, atPrompt: false, composer: null });
  // Non-ASCII text is bounded to one or two cells a character, never exact.
  expect(copilotScreen.read({ visible: 'GitHub Copilot\n> 日本語', cursorX: 8, cursorY: 1 }).composer?.text).toBe(
    '日本語',
  );
});

// Real frames of the pinned 1.0.121 TUI (captured in tmux at 120x40, BYOK provider, folder trusted; the path is replaced).
const frame = async (name: string): Promise<string> =>
  (await Bun.file(new URL(`../fixtures/tui-1.0.121-${name}.txt`, import.meta.url)).text()).replace(/\n$/u, '');

test('1.0.121: the empty framed composer is ready, with the banner on screen and after it scrolled away', async () => {
  for (const name of ['idle', 'done']) {
    const visible = await frame(name);
    expect(copilotScreen.read({ visible, cursorX: 2, cursorY: 37 })).toEqual({
      working: false,
      atPrompt: true,
      composer: { text: '', placeholder: false, pasted: false },
    });
  }
  // The finished turn's transcript scrolled the banner off: the frame alone is the proof.
  expect(await frame('done')).not.toContain('Copilot v');
});

test('1.0.121: a typed task is read back from the framed composer', async () => {
  const visible = await frame('filled');
  expect(copilotScreen.read({ visible, cursorX: 2 + 'open the pull request'.length, cursorY: 37 }).composer).toEqual({
    text: 'open the pull request',
    placeholder: false,
    pasted: false,
  });
});

test('1.0.121: a running turn is working, never a prompt, though its composer is empty', async () => {
  const visible = await frame('working');
  expect(copilotScreen.read({ visible, cursorX: 2, cursorY: 37 })).toEqual({
    working: true,
    atPrompt: false,
    composer: null,
  });
});

test('1.0.121: a frame broken below the composer, or a second footer row, is unreadable', async () => {
  const lines = (await frame('idle')).split('\n');
  const noRule = [...lines.slice(0, 38), 'not a rule', ...lines.slice(39)].join('\n');
  expect(copilotScreen.read({ visible: noRule, cursorX: 2, cursorY: 37 }).atPrompt).toBe(false);
  const twoFooters = [...lines, 'a second footer row'].join('\n');
  expect(copilotScreen.read({ visible: twoFooters, cursorX: 2, cursorY: 37 }).atPrompt).toBe(false);
  const noUpperRule = [...lines.slice(0, 36), 'status', ...lines.slice(37)].join('\n');
  // No frame and no banner left on screen: unreadable.
  expect(
    copilotScreen.read({ visible: noUpperRule.replace(/Copilot v1\.0\.121/u, 'Some tool'), cursorX: 2, cursorY: 37 })
      .atPrompt,
  ).toBe(false);
});
