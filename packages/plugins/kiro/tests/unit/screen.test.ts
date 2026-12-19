import { expect, test } from 'bun:test';
import { kiroLoginEnded, kiroScreen, kiroStartFailure } from '../../daemon/lib/screen.ts';

/** Captured from kiro-cli 3.8.1 in a private tmux server, signed out, 120x40 (2026-12-02). */
const SIGNED_OUT = '  You are not logged in. Login now?\n❯ Yes\n  No\n';
const UNKNOWN = { working: true, atPrompt: false, composer: null };

test('the signed-out login question is a dialog: not working, not at a prompt, and no composer is guessed', () => {
  expect(kiroScreen.read({ visible: SIGNED_OUT, cursorX: 0, cursorY: 3 })).toEqual({
    working: false,
    atPrompt: false,
    composer: null,
    loginEnded: 'You are not logged in. Login now?',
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

/** The exact sentences kiro-cli 3.8.1 prints when its sign-in is gone (read from the binary; the first is also the measured screen). */
const ENDED = [
  'You are not logged in. Login now?',
  'You are not logged in. Please log in with `kiro-cli login`.',
  'Authentication failed. Your credentials may be invalid or expired.',
];

test('each exact login-ended sentence on a line of its own is a hint, on any screen', () => {
  for (const sentence of ENDED) {
    const frame = `Kiro\n\n${sentence}\n\n> Ask a question`;
    expect(kiroLoginEnded(frame)).toBe(sentence);
    // The first two also match the signed-out start screen, which stays a dialog; the third is an error line in the stream.
    const base = sentence.startsWith('You are not logged in')
      ? { working: false, atPrompt: false, composer: null }
      : UNKNOWN;
    expect(kiroScreen.read({ visible: frame })).toEqual({ ...base, loginEnded: sentence });
  }
  expect(kiroScreen.read({ visible: SIGNED_OUT, cursorX: 0, cursorY: 3 })).toEqual({
    working: false,
    atPrompt: false,
    composer: null,
    loginEnded: 'You are not logged in. Login now?',
  });
});

test('quoting is never a hint: prose, a quote, an echoed prompt, a partial or loose variant, or far up the frame', () => {
  const quoted = [
    'The CLI says: Authentication failed. Your credentials may be invalid or expired. so re-run it',
    '"Authentication failed. Your credentials may be invalid or expired."',
    '> You are not logged in. Please log in with `kiro-cli login`.',
    '● Authentication failed. Your credentials may be invalid or expired.',
    'Authentication failed.',
    'Authentication failed. Your credentials may be invalid or expired',
    'authentication failed. your credentials may be invalid or expired.',
    'You are not logged in.',
    'Your Midway session has expired or is missing.',
  ];
  for (const line of quoted) expect(kiroLoginEnded(`before\n${line}\nafter`)).toBeUndefined();
  const far = `${ENDED[2]}\n${'x\n'.repeat(25)}done`;
  expect(kiroLoginEnded(far)).toBeUndefined();
  expect(kiroScreen.read({ visible: 'all good\n❯ hello' })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ visible: `x\n${ENDED[0]}`, attributed: 'different' })).toEqual(UNKNOWN);
});
