import { expect, test } from 'bun:test';
import { kiroScreen, kiroStartFailure } from '../../daemon/lib/screen.ts';

/** Captured from kiro-cli 3.8.1 in a private tmux server, signed out, 120x40 (2026-12-02). */
const SIGNED_OUT = '  You are not logged in. Login now?\n❯ Yes\n  No\n';
const UNKNOWN = { working: true, atPrompt: false, composer: null };

test('the signed-out login question is a dialog: not working, not at a prompt, and no composer is guessed', () => {
  expect(kiroScreen.read({ visible: SIGNED_OUT, cursorX: 0, cursorY: 3 })).toEqual({
    working: false,
    atPrompt: false,
    composer: null,
  });
});

test('every other screen is unreadable, including a `❯` row that a reader could mistake for a composer', () => {
  expect(kiroScreen.read({ visible: '' })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ visible: '❯ hello', cursorX: 7, cursorY: 0 })).toEqual(UNKNOWN);
  expect(
    kiroScreen.read({ visible: SIGNED_OUT, attributed: `\x1b[31m${SIGNED_OUT}`.replace('\x1b[31m', 'x') }),
  ).toEqual(UNKNOWN);
});

test('start failures are fixed sentences that name the problem plainly and never quote the screen', () => {
  const signedOut = kiroStartFailure(SIGNED_OUT);
  expect(signedOut).toContain('not signed in');
  expect(
    kiroStartFailure('Not logged in. Set the KIRO_API_KEY environment variable or run `kiro-cli login` first.'),
  ).toBe(signedOut);
  expect(kiroStartFailure('Trust this workspace?')).toContain('trust this folder');
  expect(kiroStartFailure('everything is fine')).toBeUndefined();
});
