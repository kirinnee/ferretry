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
