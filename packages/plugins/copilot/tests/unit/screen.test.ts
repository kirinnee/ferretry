import { expect, test } from 'bun:test';
import { copilotScreen, copilotStartFailure } from '../../daemon/lib/screen.ts';

test('an unrecognised screen is unreadable and working: no composer is guessed', () => {
  expect(copilotScreen.read({ visible: '> ready for input' })).toEqual({
    working: true,
    atPrompt: false,
    composer: null,
  });
});

test('the folder-trust question is waiting for a person, never a prompt', () => {
  const read = copilotScreen.read({ visible: 'Confirm folder trust\nDo you trust the files in this folder?' });
  expect(read).toEqual({ working: false, atPrompt: false, composer: null });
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
