import { expect, test } from 'bun:test';
import { antigravityLoginEnded, antigravityScreen } from '../../daemon/lib/screen.ts';

const RULE = '─'.repeat(60);
/** The documented prompt box (antigravity.google/docs/cli/prompting) with a status line under it. */
const frame = (rows: string, above = 'Welcome to Antigravity') =>
  `${above}\n\n${RULE}\n${rows}\n${RULE}\n READY  gemini-3.8-flash (high)\n`;
const PLACEHOLDER = '> Describe your next engineering task here...';

test('the documented empty prompt box reads as an idle prompt with its placeholder', () => {
  const read = antigravityScreen.read({ visible: frame(PLACEHOLDER), cursorX: 2, cursorY: 3 });
  expect(read).toEqual({
    working: false,
    atPrompt: true,
    composer: { text: 'Describe your next engineering task here...', placeholder: true, pasted: false },
  });
  const auto = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)';
  expect(antigravityScreen.read({ visible: frame(auto), cursorX: 2, cursorY: 3 }).composer?.placeholder).toBe(true);
});

test('typed text, a multi-line draft, and the placeholder words typed by a person are drafts, never empty', () => {
  const typed = antigravityScreen.read({ visible: frame('> fix the build'), cursorX: 17, cursorY: 3 });
  expect(typed.composer).toEqual({ text: 'fix the build', placeholder: false, pasted: false });
  const multi = antigravityScreen.read({ visible: frame('> first\n  second'), cursorX: 8, cursorY: 4 });
  expect(multi.composer?.text).toBe('first\nsecond');
  const same = antigravityScreen.read({ visible: frame(PLACEHOLDER), cursorX: 20, cursorY: 3 });
  expect(same.composer?.placeholder).toBe(false);
  const bare = antigravityScreen.read({ visible: frame('> '), cursorX: 2, cursorY: 3 });
  expect(bare.composer).toEqual({ text: '', placeholder: false, pasted: false });
});

test('anything but the documented shape is unreadable: no panel, a question, a choice, a misplaced or unplaced cursor', () => {
  const read = (visible: string, cursorX?: number, cursorY?: number) =>
    antigravityScreen.read({
      visible,
      ...(cursorX === undefined ? {} : { cursorX }),
      ...(cursorY === undefined ? {} : { cursorY }),
    });
  const unreadable = { working: true, atPrompt: false, composer: null };
  // a sign-in screen, or any frame with no prompt panel
  expect(read('Sign in to continue\nOpen the link in your browser', 2, 1)).toEqual(unreadable);
  expect(read(`${RULE}\n> Describe your next engineering task here...\n`, 2, 1)).toEqual(unreadable);
  // a question panel, drawn over or beside the box
  expect(read(frame(PLACEHOLDER, 'Accept this file edit?'), 2, 3)).toEqual(unreadable);
  expect(
    read(frame(PLACEHOLDER, 'Allow creation of this file?\n> 1. Yes, allow creation\n  2. No, deny creation'), 2, 5),
  ).toEqual(unreadable);
  expect(read(frame('> 1. Yes, allow creation'), 2, 3)).toEqual(unreadable);
  expect(read(frame('Run this command? (y/n)'), 2, 3)).toEqual(unreadable);
  // a cursor that is not in the box, left of the text column, or absent
  expect(read(frame(PLACEHOLDER), 2, 0)).toEqual(unreadable);
  expect(read(frame(PLACEHOLDER), 2, 4)).toEqual(unreadable);
  expect(read(frame(PLACEHOLDER), 1, 3)).toEqual(unreadable);
  expect(read(frame(PLACEHOLDER))).toEqual(unreadable);
  // ink that does not belong to this frame
  expect(
    antigravityScreen.read({ visible: frame(PLACEHOLDER), attributed: '\x1b[2mother frame', cursorX: 2, cursorY: 3 }),
  ).toEqual(unreadable);
});

/** The exact sentences agy carries for a sign-in that is gone (1.5.24's binary; the last one is 1.5.32's first-run screen, seen live). */
const ENDED = [
  'authentication expired; please sign in again',
  'OAuth session expired or revoked',
  'Welcome back! You are currently not signed in.',
  'You are not logged into Antigravity.',
  'Welcome to the Antigravity CLI. You are currently not signed in.',
];

test('each exact login-ended sentence on a line of its own is a hint, with or without the prompt box', () => {
  for (const sentence of ENDED) {
    expect(antigravityLoginEnded(`${sentence}\n`)).toBe(sentence);
    expect(antigravityScreen.read({ visible: `${sentence}\n` })).toEqual({
      working: true,
      atPrompt: false,
      composer: null,
      loginEnded: sentence,
    });
  }
  const boxed = antigravityScreen.read({
    visible: frame(PLACEHOLDER, ENDED[0]),
    cursorX: 2,
    cursorY: 3,
  });
  expect(boxed).toMatchObject({ atPrompt: true, loginEnded: ENDED[0] });
});

test('quoting is never a hint: prose, a quote, a draft in the box, a loose variant, or far up the frame', () => {
  const quoted = [
    'It printed authentication expired; please sign in again and stopped',
    '"OAuth session expired or revoked"',
    '● OAuth session expired or revoked',
    'Authentication expired; please sign in again',
    'authentication expired; please sign in again.',
    'OAuth session expired',
    'Sign-in update needed',
    'Print mode: not logged in and no controlling terminal; cannot complete interactive login',
  ];
  for (const line of quoted) expect(antigravityLoginEnded(`before\n${line}\nafter`)).toBeUndefined();
  const draft = antigravityScreen.read({
    visible: frame(`> ${ENDED[1]}`),
    cursorX: 2 + (ENDED[1]?.length ?? 0),
    cursorY: 3,
  });
  expect(draft).toMatchObject({ atPrompt: true, composer: { text: ENDED[1] } });
  expect(draft).not.toHaveProperty('loginEnded');
  expect(antigravityLoginEnded(`${ENDED[0]}\n${'x\n'.repeat(25)}done`)).toBeUndefined();
  const healthy = antigravityScreen.read({ visible: frame(PLACEHOLDER), cursorX: 2, cursorY: 4 });
  expect(healthy).not.toHaveProperty('loginEnded');
});
