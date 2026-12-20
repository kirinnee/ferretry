import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/** A full-width horizontal rule: what the documented prompt panel is drawn between. */
const RULE = /^\s*[─━]{8,}\s*$/u;
/** The documented first row of the prompt box: `> Describe your next engineering task here...`. */
const PROMPT_ROW = /^\s*>(?: (.*))?$/u;
/** A numbered choice (`> 1. Yes, allow creation`) is a permission panel's selected row, never the composer. */
const CHOICE_ROW = /^\s*>\s*\d+\.\s/u;
/** Questions agy's permission and diff panels ask; a frame that shows one is not an idle prompt. */
const QUESTION = /Accept this file edit\?|Allow creation of this file\?|\(y\/n\)|\[y\/n\]/iu;
/** The empty prompt's placeholder (agy 1.5.32 draws a bare `>` instead; the older hint is still accepted): the default hint, or the active mode's (`Auto mode: edits & … (shift+tab to cycle)`). */
const PLACEHOLDER =
  /^(?:Describe your next engineering task here(?:\.\.\.|…)|[A-Za-z][A-Za-z -]* mode: .*\(shift\+tab to cycle\))$/u;
/** Where the typed text starts on the first row: after `> `. */
const TEXT_COLUMN = 2;

/**
 * The sentences agy itself carries (read from 1.5.24's binary; the first-run one below was seen on 1.5.32's screen) for a sign-in that is gone, EXACT (read from the binary with `rg -a`; how each
 * renders on screen is not captured, G). No case, punctuation or glyph variant is accepted. Not here, on purpose: `Sign-in update
 * needed` (a missing permission; the login is alive) and `Print mode: not logged in …` (a start, not an end).
 */
const LOGIN_ENDED_SENTENCES: ReadonlySet<string> = new Set([
  'authentication expired; please sign in again',
  'OAuth session expired or revoked',
  'Welcome back! You are currently not signed in.',
  'You are not logged into Antigravity.',
  // 1.5.32's first-run screen in a home with no sign-in (a ferret whose private home holds none): the menu follows it.
  'Welcome to the Antigravity CLI. You are currently not signed in.',
]);

/** How far up from the bottom of the frame a sentence still counts as what the screen says now. */
const LOGIN_ENDED_WINDOW_LINES = 20;

/**
 * The login-ended sentence this frame shows, or `undefined`: the WHOLE of one trimmed line in the last
 * {@link LOGIN_ENDED_WINDOW_LINES} lines. A sentence inside prose, a quote, an echoed `> …` prompt or the prompt box's own
 * draft is never it. A hint only — Logins decides from the login's own file.
 */
export function antigravityLoginEnded(visible: string): string | undefined {
  const lines = visible.replaceAll('\r\n', '\n').split('\n').slice(-LOGIN_ENDED_WINDOW_LINES);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] as string).trim();
    if (LOGIN_ENDED_SENTENCES.has(line)) return line;
  }
  return undefined;
}

/** Whether any of these screen lines is one of agy's question panels (a file edit, a file creation, a y/n): the frame is then not an idle prompt. */
export const antigravityAsking = (lines: readonly string[]): boolean => lines.some(line => QUESTION.test(line));

/**
 * Best effort from agy's DOCUMENTED prompt box (antigravity.google/docs/cli/prompting, `modes`): a sticky panel drawn between
 * two horizontal rules whose first row starts `> `, with the status line below it. No real screen was captured (the CLI needs
 * the owner's sign-in; README Known gaps), so this reads only that shape and refuses everything else: no rules, a question
 * panel, a numbered choice, a cursor outside the panel or an unplaced cursor all leave the frame unreadable, and Ferrets then
 * sends no automatic keys. It cannot tell a streaming turn from an idle one (agy keeps the panel while it works), so it
 * never says the agent is busy; a message sent then is queued by agy's own setting.
 */
export const antigravityScreen: HarnessScreenReader = {
  key: 'antigravity',
  read(frame) {
    if (frame.attributed !== undefined && stripVTControlCharacters(frame.attributed) !== frame.visible) return UNKNOWN;
    const reading = readPromptBox(frame);
    const loginEnded = antigravityLoginEnded(frame.visible);
    return loginEnded === undefined ? reading : { ...reading, loginEnded };
  },
};

function readPromptBox({
  visible,
  cursorX,
  cursorY,
}: Parameters<HarnessScreenReader['read']>[0]): HarnessScreenReading {
  const lines = visible.replaceAll('\r\n', '\n').split('\n');
  if (antigravityAsking(lines)) return UNKNOWN;
  const closing = lines.findLastIndex(line => RULE.test(line));
  const opening = closing < 1 ? -1 : lines.findLastIndex((line, index) => index < closing && RULE.test(line));
  if (opening < 0 || closing - opening < 2) return UNKNOWN;
  const first = lines[opening + 1] ?? '';
  if (CHOICE_ROW.test(first) || !PROMPT_ROW.test(first)) return UNKNOWN;
  if (cursorX === undefined || cursorY === undefined) return UNKNOWN;
  if (cursorY <= opening || cursorY >= closing || cursorX < TEXT_COLUMN) return UNKNOWN;
  const rows = lines.slice(opening + 1, closing);
  const text = rows
    .map((row, index) => (index === 0 ? row.replace(/^\s*>\s?/u, '') : row.replace(/^ {0,2}/u, '')).trimEnd())
    .join('\n')
    .trim();
  // Only an untouched cursor over the exact documented hint is a placeholder; the same words typed are a draft.
  const placeholder =
    text === '' ? false : PLACEHOLDER.test(text) && cursorY === opening + 1 && cursorX === TEXT_COLUMN;
  return { working: false, atPrompt: true, composer: { text, placeholder, pasted: false } };
}
