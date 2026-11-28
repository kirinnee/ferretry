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
