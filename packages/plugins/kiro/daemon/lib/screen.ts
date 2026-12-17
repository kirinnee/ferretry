import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

/** Every screen this reader does not recognise is unreadable: no composer is guessed and no key is ever sent for it. */
const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };
/** A dialog that waits for a person: not working, not at a prompt, and nothing typed into it. */
const DIALOG: HarnessScreenReading = { working: false, atPrompt: false, composer: null };

const NOT_SIGNED_IN = /you are not logged in|not logged in\. set the kiro_api_key/iu;
const TRUST = /trust this workspace\?/iu;

/**
 * The sentences kiro-cli 3.8.1 itself prints when its sign-in is gone, EXACT (read from the binary with `rg -a`; the first is
 * also the measured signed-out screen). No case, punctuation or glyph variant is accepted: a loose match would read a
 * conversation that merely talks about logging in.
 */
const LOGIN_ENDED_SENTENCES: ReadonlySet<string> = new Set([
  'You are not logged in. Login now?',
  'You are not logged in. Please log in with `kiro-cli login`.',
  'Authentication failed. Your credentials may be invalid or expired.',
]);

/** How far up from the bottom of the frame a sentence still counts as what the screen says now. */
const LOGIN_ENDED_WINDOW_LINES = 20;

/**
 * The login-ended sentence this frame shows, or `undefined`. It must be the WHOLE of one trimmed line in the last
 * {@link LOGIN_ENDED_WINDOW_LINES} lines: a sentence inside prose, a quote or an echoed prompt (`> …`) is never it. How the
 * line renders in the signed-in TUI is not captured (G); this is only a hint — Logins decides from the login's own file.
 */
export function kiroLoginEnded(visible: string): string | undefined {
  const lines = visible.replaceAll('\r\n', '\n').split('\n').slice(-LOGIN_ENDED_WINDOW_LINES);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] as string).trim();
    if (LOGIN_ENDED_SENTENCES.has(line)) return line;
  }
  return undefined;
}

/**
 * The signed-in kiro-cli 3.11.1 TUI (REAL captures, 120x40: `tests/fixtures/screens`). From the bottom of the frame up:
 *
 *   ────────────────────────────  a rule
 *   Default · auto · ◔ 1%        /work  the status row: agent, mode, context use, work folder
 *   (blank)
 *   ›  ask a question or describe a task ↵   the composer, or `›  Kiro is working · 12s · Type to steer · Ctrl+S to queue`
 *   (indented rows of a multi-line composer, then blank rows to the bottom)
 *
 * Typed text sits after `› ` (ONE space) and the cursor at its end; the two-space rows are Kiro's own hints, drawn after the
 * cursor, never text. A turn that is running draws `<glyph> Thinking... (esc to cancel)` (or `Working...`) above the rule; a
 * tool that needs approval replaces the composer with a menu ending `esc to close · ↑↓ to navigate · ↵ to select`.
 */
const RULE = /^─{20,}$/u;
const STATUS = /^\S[^·]*· [^·]+ · \S+ \d+%(?:\s|$)/u;
const PROMPT = /^›(?: (.*))?$/u;
const IDLE_HINT = '›  ask a question or describe a task ↵';
const WORKING_HINT = /^› {2}Kiro is working · [0-9hms ]+ · Type to steer · Ctrl\+S to queue$/u;
const SPINNER = /^\S+ (?:Thinking|Working)\.\.\. \(esc to cancel\)$/u;
const MENU_FOOTER = /^ esc to close · ↑↓ to navigate · ↵ to select/u;
/** Where the first prompt row sits under the status row, and the column typed text starts at. */
const INPUT_COLUMN = 2;
const ASCII = /^[\x20-\x7e]*$/u;
/** How far up from the bottom a menu footer still counts as what the screen shows now, and how far above the rule a spinner does. */
const MENU_WINDOW_LINES = 14;
const SPINNER_WINDOW_LINES = 5;

const BUSY: HarnessScreenReading = { working: true, atPrompt: false, composer: null };
const idle = (text: string): HarnessScreenReading => ({
  working: false,
  atPrompt: true,
  composer: { text, placeholder: false, pasted: false },
});

/** The composer a frame proves, `'busy'` for a running turn, or `undefined` when the frame is not the captured layout. */
function composerOf(
  lines: readonly string[],
  cursorX: number | undefined,
  cursorY: number | undefined,
): HarnessScreenReading | undefined {
  const status = lines.findLastIndex(
    (line, index) => index > 0 && STATUS.test(line) && RULE.test(lines[index - 1] ?? ''),
  );
  const first = status + 2;
  if (status < 0 || (lines[status + 1] ?? '').trim() !== '' || !PROMPT.test(lines[first] ?? '')) return undefined;
  if (cursorX === undefined || cursorY === undefined || cursorY < first) return undefined;
  if (lines.slice(cursorY + 1).some(line => line.trim() !== '')) return undefined;
  const head = lines[first] as string;
  if (WORKING_HINT.test(head)) return cursorY === first && cursorX === INPUT_COLUMN ? BUSY : undefined;
  if (head === IDLE_HINT) return cursorY === first && cursorX === INPUT_COLUMN ? idle('') : undefined;
  const rows = lines
    .slice(first, cursorY + 1)
    .map((line, index) => (index === 0 ? (PROMPT.exec(line)?.[1] ?? '') : line.slice(INPUT_COLUMN)));
  // A continuation row is indented under the text, or blank; anything else is not part of this composer.
  if (lines.slice(first + 1, cursorY + 1).some(line => line !== '' && !line.startsWith('  '))) return undefined;
  const last = rows.at(-1)?.trimEnd() ?? '';
  const cells = [...last].length;
  // tmux trims blank cells, so the cursor — not the drawn row — says where the typed text ends. ASCII is exact; other text is
  // bounded by one to two cells per character since wide glyphs are not measured here.
  const column = cursorX - INPUT_COLUMN;
  if (ASCII.test(last) ? column !== cells : column < cells || column > cells * 2) return undefined;
  // Steer text typed over a running turn looks like any typed text; the spinner above the rule is what says it is still running.
  const rule = status - 1;
  if (lines.slice(Math.max(0, rule - SPINNER_WINDOW_LINES), rule).some(line => SPINNER.test(line.trim()))) return BUSY;
  return idle(rows.join('\n').trimEnd());
}

/**
 * The reader recognises the captured signed-in layout (idle, running, typed text, a tool-approval menu: `tests/fixtures/screens`),
 * the two screens measured on 3.8.1 when signed out — `You are not logged in. Login now?` with Yes/No — and the documented
 * workspace-trust question. Everything else is unreadable: no composer is guessed, so Conversation sends nothing for it.
 */
export const kiroScreen: HarnessScreenReader = {
  key: 'kiro',
  read({ visible, attributed, cursorX, cursorY }) {
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    const lines = visible.replaceAll('\r\n', '\n').split('\n');
    const loginEnded = kiroLoginEnded(visible);
    // The captured signed-in layout is judged first: words in the conversation above it (a quoted login question) never turn it
    // into a dialog. Only a screen that is not that layout falls back to the menus and the two measured start-up questions.
    const reading =
      composerOf(lines, cursorX, cursorY) ??
      (isMenu(lines) || NOT_SIGNED_IN.test(visible) || TRUST.test(visible) ? DIALOG : UNKNOWN);
    return loginEnded === undefined ? reading : { ...reading, loginEnded };
  },
};

/** A menu that waits for a person (tool approval, a picker): its footer is among the last drawn rows, below which only blanks. */
function isMenu(lines: readonly string[]): boolean {
  const end = lines.findLastIndex(line => line.trim() !== '') + 1;
  return lines.slice(Math.max(0, end - MENU_WINDOW_LINES), end).some(line => MENU_FOOTER.test(line));
}

/** Fixed sentences for the start-up screens Kiro shows; never a quote of the screen. */
export function kiroStartFailure(screen: string): string | undefined {
  if (NOT_SIGNED_IN.test(screen))
    return 'Kiro is not signed in. Sign in on this machine once with `kiro-cli login` (and set `signIn: host` in harness-kiro.yaml), or give this runtime a Kiro API key login (a KIRO_API_KEY).';
  if (TRUST.test(screen)) return 'Kiro is asking whether to trust this folder; answer it in the terminal.';
  return undefined;
}
