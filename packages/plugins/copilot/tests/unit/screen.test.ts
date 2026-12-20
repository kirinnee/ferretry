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
/** The folder-trust dialog's layout as a framed block at the bottom of the screen (hand-built variants; the recorded dialog is tui-1.0.121-trust.txt). */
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

test('1.0.121: the recorded folder-trust dialog is waiting for a person, never a prompt', async () => {
  // Captured from the pinned binary at 120x40 in a private tmux with an isolated home and no login (the path is replaced).
  const visible = await frame('trust');
  expect(copilotScreen.read({ visible, cursorX: 8, cursorY: 6 })).toEqual(WAITING);
  expect(copilotScreen.read({ visible })).toEqual(WAITING);
  expect(copilotStartFailure(visible)).toContain('trust this folder');
});

test('1.0.121: the first idle frame (banner, update notice, manual approval) is ready, with the cursor on the prompt', async () => {
  const visible = await frame('start');
  expect(copilotScreen.read({ visible, cursorX: 2, cursorY: 37 })).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: '', placeholder: false, pasted: false },
  });
});

const UNREADABLE = { working: true, atPrompt: false, composer: null };

test('1.0.121: only a footer this reader has seen is evidence of an idle composer', async () => {
  const lines = (await frame('idle')).split('\n');
  const withFooter = (footer: string) => [...lines.slice(0, -1), footer].join('\n');
  for (const footer of [
    ' ↑ open sidebar · Interactive · Allow All · / commands · ? help · tab next tab    glm-4.7',
    ' Update: v1.0.129 · run /  ·  ← open sidebar · Interactive · Manual Approval · / commands · tab next tab   fake-model',
    ' Interactive · Allow All · @ files/sessions · # issues   glm-4.7',
  ])
    expect(copilotScreen.read({ visible: withFooter(footer), cursorX: 2, cursorY: 37 }).atPrompt).toBe(true);
  for (const footer of [
    '',
    ' Do you want to allow this command? ↑/↓ to navigate · enter to select · esc to cancel',
    ' Interactive · Plan · / commands',
    ' Interactive · Allow All · 1. Yes  2. No',
    ' ↑ open sidebar · Allow All · / commands',
    ' Autopilot · Allow All · / commands',
    ' something nobody has seen',
  ])
    expect(copilotScreen.read({ visible: withFooter(footer), cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
});

test('1.0.121: a dialog that replaced the composer inside the frame is unreadable, whatever it says', async () => {
  const lines = (await frame('idle')).split('\n');
  const asked = [
    ...lines.slice(0, 37),
    '❯ Yes, allow once',
    lines[38] ?? '',
    ' Allow Copilot to run `rm -rf build`?  ↑/↓ to navigate · enter to select',
  ].join('\n');
  expect(copilotScreen.read({ visible: asked, cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
});

test('1.0.121: a wrapped composer and a narrower terminal read the same; a mismatched capture does not', async () => {
  const lines = (await frame('filled')).split('\n');
  const rules = lines.map(line => (/^─+$/u.test(line) ? '─'.repeat(40) : line));
  const narrow = rules.join('\n');
  expect(
    copilotScreen.read({ visible: narrow, cursorX: 2 + 'open the pull request'.length, cursorY: 37 }).atPrompt,
  ).toBe(true);
  const wrapped = [...rules.slice(0, 37), '❯ open the', '  pull request', ...rules.slice(38)].join('\n');
  expect(copilotScreen.read({ visible: wrapped, cursorX: 2 + 'pull request'.length, cursorY: 38 }).composer?.text).toBe(
    'open the\npull request',
  );
  // The frame row above the composer moved (a resize mid-capture): the rule is no longer where the composer says.
  expect(copilotScreen.read({ visible: wrapped, cursorX: 2 + 'pull request'.length, cursorY: 37 })).toEqual(UNREADABLE);
  // The attributed capture is another frame than the plain one: never trusted.
  const visible = await frame('idle');
  expect(copilotScreen.read({ visible, attributed: `\u001b[1m${visible}x`, cursorX: 2, cursorY: 37 })).toEqual(
    UNREADABLE,
  );
  expect(
    copilotScreen.read({ visible, attributed: `\u001b[1m${visible}\u001b[0m`, cursorX: 2, cursorY: 37 }).atPrompt,
  ).toBe(true);
});

test('1.0.121: the recorded start frame cut off above its lower rule and footer is never ready via the legacy layout', async () => {
  const lines = (await frame('start')).split('\n');
  // Rows 0..37 only: banner, upper rule and the composer row; the lower rule and the footer are missing.
  const cut = lines.slice(0, 38).join('\n');
  expect(copilotScreen.read({ visible: cut, cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
  // Rule below but no footer, and a 1.0 frame whose banner scrolled away but whose transcript says "GitHub Copilot".
  const noFooter = lines.slice(0, 39).join('\n');
  expect(copilotScreen.read({ visible: noFooter, cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
  const quoted = [...lines.slice(0, 10), ' GitHub Copilot said hi', ...lines.slice(11, 38)].join('\n');
  expect(copilotScreen.read({ visible: quoted, cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
});

test('1.0.121: an idle footer followed by a state this reader has not seen is not ready', async () => {
  const lines = (await frame('idle')).split('\n');
  const withFooter = (footer: string) => [...lines.slice(0, -1), footer].join('\n');
  for (const footer of [
    ' ↑ open sidebar · Interactive · Allow All · / commands · ? help · tab next tab · Plan mode    glm-4.7',
    ' ↑ open sidebar · Interactive · Allow All · / commands · ? help · tab next tab    glm-4.7 · Do you want to allow?',
    ' Interactive · Allow All · @ files/sessions · # issues · 1. Yes  2. No',
    ' Interactive · Allow All · / commands · enter to select',
    ' Interactive · Allow All · / commands   Do you want to allow this command',
    'Press any key · Interactive · Allow All · / commands',
  ])
    expect(copilotScreen.read({ visible: withFooter(footer), cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
  // Every recorded idle footer, and the two optional pieces left out, are still ready.
  for (const footer of [
    ' ↑ open sidebar · Interactive · Allow All · / commands · ? help · tab next tab    glm-4.7',
    ' Interactive · Manual Approval · / commands',
    ' ← open sidebar · Interactive · Allow All · / commands · ? help',
  ])
    expect(copilotScreen.read({ visible: withFooter(footer), cursorX: 2, cursorY: 37 }).atPrompt).toBe(true);
});

test('1.0.121: a model-less idle prefix followed by a stray word is not ready; only a right-aligned model id is', async () => {
  const lines = (await frame('idle')).split('\n');
  const withFooter = (footer: string) => [...lines.slice(0, -1), footer].join('\n');
  const prefix = ' ↑ open sidebar · Interactive · Allow All · / commands · ? help · tab next tab';
  for (const footer of [
    `${prefix} Pending`,
    `${prefix}  Pending`,
    `${prefix}    Approval`,
    `${prefix}    Pending approval`,
  ])
    expect(copilotScreen.read({ visible: withFooter(footer), cursorX: 2, cursorY: 37 })).toEqual(UNREADABLE);
  // A model id is right-aligned (padded off the key list) and carries a digit, a dot or a dash, as every recorded one does.
  for (const model of ['glm-4.7', 'gpt-5', 'claude-sonnet-4.5', 'o3', 'fake-model'])
    expect(copilotScreen.read({ visible: withFooter(`${prefix}    ${model}`), cursorX: 2, cursorY: 37 }).atPrompt).toBe(
      true,
    );
});

test('the 1.0 banner matches 1.x and later only: a 0.x banner is the pre-1.0 layout', () => {
  const unframed = (banner: string) => ({ visible: `${banner}\n> `, cursorX: 2, cursorY: 1 });
  // A 1.x or later banner without the 1.0 frame around the composer is never read through the legacy fallback.
  for (const banner of [
    'GitHub Copilot v1.0.114',
    'Copilot v1.0.121 uses AI.',
    'GitHub Copilot v2.3.0',
    'GitHub Copilot v10.0.0',
  ])
    expect(copilotScreen.read(unframed(banner))).toEqual(UNREADABLE);
  // A versioned 0.x banner is pre-1.0 and reads through the legacy layout.
  for (const banner of ['GitHub Copilot v0.0.403', 'GitHub Copilot v0.9.12'])
    expect(copilotScreen.read(unframed(banner))).toEqual({
      working: false,
      atPrompt: true,
      composer: { text: '', placeholder: false, pasted: false },
    });
});
