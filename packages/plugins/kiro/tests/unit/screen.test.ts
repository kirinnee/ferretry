import { readFileSync } from 'node:fs';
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

/**
 * REAL frames of the signed-in kiro-cli 3.11.1 TUI, captured from `tmux capture-pane` in a private tmux server (120x40, a Google
 * sign-in on the host, one tiny prompt: "reply with ok") on 2026-12-17. Only the work folder's path was replaced by a fake of the
 * same length. `cursors.json` holds `#{cursor_x} #{cursor_y}` of each capture.
 */
const CURSORS = JSON.parse(
  readFileSync(new URL('../fixtures/screens/cursors.json', import.meta.url), 'utf8'),
) as Record<string, { x: number; y: number }>;
const frame = (name: string) => ({
  visible: readFileSync(new URL(`../fixtures/screens/${name}.txt`, import.meta.url), 'utf8'),
  cursorX: CURSORS[name]?.x,
  cursorY: CURSORS[name]?.y,
});
const IDLE = { working: false, atPrompt: true, composer: { text: '', placeholder: false, pasted: false } };
const BUSY = { working: true, atPrompt: false, composer: null };

test('a captured idle prompt is an empty composer at a prompt, not a placeholder to type over', () => {
  expect(kiroScreen.read(frame('idle'))).toEqual(IDLE);
});

test('a captured finished reply (turn summary, then the idle prompt) is idle again', () => {
  expect(kiroScreen.read(frame('finished'))).toEqual(IDLE);
  expect(kiroScreen.read(frame('finished-rated'))).toEqual(IDLE);
});

test('a captured running turn is working with no composer to type into, with or without steer text typed over it', () => {
  expect(kiroScreen.read(frame('working-hint'))).toEqual(BUSY);
  expect(kiroScreen.read(frame('working-steer'))).toEqual(BUSY);
});

test('typed text, one line or several, is read back from the composer, never from a placeholder', () => {
  expect(kiroScreen.read(frame('typed'))).toEqual({
    ...IDLE,
    composer: { text: 'reply with ok', placeholder: false, pasted: false },
  });
  expect(kiroScreen.read(frame('multiline'))).toEqual({
    ...IDLE,
    composer: { text: 'line one\nline two', placeholder: false, pasted: false },
  });
});

test('a captured tool-approval menu is a dialog: not working, not at a prompt, and nothing is typed into it', () => {
  expect(kiroScreen.read(frame('approval'))).toEqual({ working: false, atPrompt: false, composer: null });
});

test('a composer is read only where the cursor proves it: no cursor, a cursor off the row or text below it is unreadable', () => {
  const typed = frame('typed');
  expect(kiroScreen.read({ visible: typed.visible })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ ...typed, cursorX: 3 })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ ...typed, cursorX: 1 })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ ...typed, cursorY: 3 })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ ...typed, visible: `${typed.visible.trimEnd()}\nstray row below` })).toEqual(UNKNOWN);
  const idle = frame('idle');
  expect(kiroScreen.read({ ...idle, cursorX: 5 })).toEqual(UNKNOWN);
});

test('a frame that is not the captured layout is unreadable: no rule above the status row, or no prompt row under it', () => {
  const idle = frame('idle');
  expect(kiroScreen.read({ ...idle, visible: idle.visible.replace(/^─+$/mu, '') })).toEqual(UNKNOWN);
  expect(kiroScreen.read({ ...idle, visible: idle.visible.replace('›  ask a question', '>  ask a question') })).toEqual(
    UNKNOWN,
  );
  expect(kiroScreen.read({ ...idle, visible: idle.visible.replace(/^Default.*$/mu, 'Default') })).toEqual(UNKNOWN);
  expect(
    kiroScreen.read({ ...frame('typed'), visible: frame('typed').visible.replace('\n\n› reply', '\n› reply') }),
  ).toEqual(UNKNOWN);
});

test('wide characters are bounded by the cursor, a blank continuation row is part of the text, an odd row is not', () => {
  const base = frame('typed');
  const wide = base.visible.replace('reply with ok', '日本語');
  expect(kiroScreen.read({ ...base, visible: wide, cursorX: 8 })).toEqual({
    ...IDLE,
    composer: { text: '日本語', placeholder: false, pasted: false },
  });
  expect(kiroScreen.read({ ...base, visible: wide, cursorX: 40 })).toEqual(UNKNOWN);
  const blank = base.visible.replace('› reply with ok\n', '› reply with ok\n\n');
  expect(kiroScreen.read({ ...base, visible: blank, cursorX: 2, cursorY: 20 })).toEqual({
    ...IDLE,
    composer: { text: 'reply with ok', placeholder: false, pasted: false },
  });
  const odd = base.visible.replace('› reply with ok\n', '› reply with ok\nnot indented\n');
  expect(kiroScreen.read({ ...base, visible: odd, cursorX: 12, cursorY: 20 })).toEqual(UNKNOWN);
});

test('the same words in the conversation above never make a signed-in frame a dialog or a signed-out one', () => {
  const idle = frame('idle');
  const quoted = idle.visible.replace(
    'Approve for me',
    'You are not logged in. Login now? Trust this workspace? Approve for me',
  );
  expect(kiroScreen.read({ ...idle, visible: quoted })).toEqual(IDLE);
});

test('a menu footer far above the prompt is history, and a menu with no composer under it is a dialog', () => {
  const idle = frame('idle');
  const old = `${' esc to close · ↑↓ to navigate · ↵ to select · Tab to edit\n'}${idle.visible}`;
  expect(kiroScreen.read({ ...idle, visible: old, cursorY: (idle.cursorY ?? 0) + 1 })).toEqual(IDLE);
  expect(kiroScreen.read({ visible: ' esc to close · ↑↓ to navigate · ↵ to select\n' })).toEqual({
    working: false,
    atPrompt: false,
    composer: null,
  });
});
