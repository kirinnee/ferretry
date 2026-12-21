import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

/** Every screen this reader does not recognise is unreadable: no composer is guessed and no key is ever sent for it. */
const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/**
 * Composer reading. A screen is readable only on POSITIVE evidence: the cursor on a prompt row at its input column
 * (empty) or at the end of the typed text (filled), and either Copilot's 1.0 frame (two rules around the composer and a
 * footer line this file recognises as an idle one) or, for the older layout, its banner with nothing drawn below. Filled
 * composers are what composer-fill must read to prove a typed task landed. A footer, dialog or status this file has not
 * been shown stays unreadable; no placeholder is ever inferred from words. Measured on the pinned 1.0.121: the idle frames,
 * the working frame and the folder-trust dialog. NOT yet measured (declared gap): a tool-permission request screen and
 * every other dialog; they are unreadable by this rule, never matched by name.
 */
const TRUST = /confirm folder trust|do you trust the files in this folder/iu;
/** One border row of a framed block: a full-width rule, or a box's top or bottom edge. */
const BORDER = /^[╭╰┌└]?─{8,}[╮╯┐┘]?$/u;
const DIALOG = /choose|select|confirm|allow|permission|sign in|log in/iu;
const PROMPT = /^[>❯](?: (.*))?$/u;
const INPUT_COLUMN = 2;
const ASCII = /^[\x20-\x7e]*$/u;
/** The pre-1.0 banner; it scrolls away after the first turn. */
const PRE_ONE_BANNER = /GitHub Copilot/u;
/** The 1.0 banner (`Copilot v1.0.121 uses AI.`), version 1.x or later: a screen carrying it is a 1.0 frame and never takes the legacy fallback. A 0.x banner is the pre-1.0 layout. */
const MODERN_BANNER = /Copilot v[1-9]\d*\.\d+\.\d+/u;
/** A full-width rule: 1.0 draws one above and one below the composer. */
const RULE = /^─{8,}$/u;
/** 1.0's footer while a turn runs (measured, 1.0.121: `● Working · 154 B ctrl+c interrupt`). */
const WORKING = /\bWorking\b.*ctrl\+c interrupt/u;
/**
 * The footer of an idle composer (measured, 1.0.121): the interaction mode, the permission mode the CLI was started in and
 * the keys offered, e.g. `↑ open sidebar · Interactive · Allow All · / commands · ? help · tab next tab`, `… · @ files/sessions
 * · # issues` once something is typed, or `Update: v1.0.129 · … · Interactive · Manual Approval · / commands …` at start-up.
 * A footer outside these (another mode, a request being asked) is not evidence the composer is live.
 */
const IDLE_FOOTER = new RegExp(
  [
    '^\\s*',
    '(?:Update: v\\d+\\.\\d+\\.\\d+ · run /\\s+·\\s+)?', // start-up update notice
    '(?:[↑←] open sidebar · )?',
    'Interactive · (?:Allow All|Manual Approval) · ',
    '(?:\\/ commands(?: · \\? help)?(?: · tab next tab)?|@ files\\/sessions · # issues)',
    // The model name, right-aligned: padded off the key list (two or more spaces) and shaped like an id (every recorded one
    // carries a digit, a dot or a dash). A bare word after the keys (`Pending`) is a state this reader has not seen.
    '(?:\\s{2,}(?=[\\w.:\\/-]*[\\d.:\\/-])[\\w.:\\/-]+)?',
    '\\s*$',
  ].join(''),
  'u',
);

/**
 * Measured, 1.0.121 (`tests/fixtures/tui-1.0.121-*.txt`): the composer sits between two rules, with the footer below the
 * second. The frame is the proof that the composer is live, so it is read even after the banner has scrolled away.
 * `undefined` when the screen is not that frame around the composer, or its footer is neither the working nor a known idle
 * one.
 */
function framed(lines: readonly string[], first: number, cursorY: number): 'working' | 'ready' | undefined {
  if (!RULE.test(lines[first - 1] ?? '') || !RULE.test(lines[cursorY + 1] ?? '')) return undefined;
  const footer = lines.slice(cursorY + 2).filter(line => line.trim() !== '');
  if (footer.length !== 1) return undefined;
  if (WORKING.test(footer[0] ?? '')) return 'working';
  return IDLE_FOOTER.test(footer[0] ?? '') ? 'ready' : undefined;
}

/**
 * The live folder-trust dialog is identified by its LAYOUT: a framed block (two border rows) at the very bottom of the
 * screen, with at most one footer hint row under it, whose frame holds the trust wording and is not a composer (its first
 * row is not a prompt row). The same words in the agent's reply, in a closed dialog with output below it, or typed into the
 * composer are text, never the dialog — a whole-screen word scan hid the live composer and stalled queued input.
 */
function trustDialogAtBottom(lines: readonly string[]): boolean {
  const drawn = lines.map(line => line.trimEnd());
  while (drawn.length > 0 && drawn.at(-1) === '') drawn.pop();
  let bottom = drawn.length - 1;
  if (bottom >= 0 && !BORDER.test(drawn[bottom] ?? '')) bottom--; // the one footer hint row
  if (bottom < 0 || !BORDER.test(drawn[bottom] ?? '')) return false;
  let top = bottom - 1;
  while (top >= 0 && !BORDER.test(drawn[top] ?? '')) top--;
  if (top < 0) return false;
  const inside = drawn.slice(top + 1, bottom).filter(line => line.trim() !== '');
  return !PROMPT.test(inside[0] ?? '') && TRUST.test(inside.join('\n'));
}

/** The composer ending on the cursor's row: a prompt row, then rows indented under it. `undefined` if none. */
function composerAt(
  lines: readonly string[],
  cursorY: number,
  cursorX: number,
): { readonly first: number; readonly text: string } | undefined {
  let first = cursorY;
  while (first >= 0 && !PROMPT.test(lines[first] ?? '')) {
    if (!/^ {2}\S/u.test(lines[first] ?? '') || cursorY - first >= 200) return undefined;
    first--;
  }
  if (first < 0) return undefined;
  const rows = lines
    .slice(first, cursorY + 1)
    .map((line, index) => (index === 0 ? (PROMPT.exec(line)?.[1] ?? '') : line.slice(2)));
  const text = rows.join('\n').trimEnd();
  const last = rows.at(-1)?.trimEnd() ?? '';
  const cells = [...last].length;
  // tmux trims blank cells, so the cursor — not the drawn row — says where the typed text ends. ASCII is exact;
  // other text is bounded by one to two cells per character since wide glyphs are not measured here.
  const column = cursorX - INPUT_COLUMN;
  if (ASCII.test(last) ? column !== cells : column < cells || column > cells * 2) return undefined;
  return { first, text };
}

export const copilotScreen: HarnessScreenReader = {
  key: 'copilot',
  read({ visible, attributed, cursorX, cursorY }) {
    if (trustDialogAtBottom(visible.replaceAll('\r\n', '\n').split('\n')))
      return { working: false, atPrompt: false, composer: null };
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    if (cursorY === undefined || cursorX === undefined || cursorX < INPUT_COLUMN) return UNKNOWN;
    const lines = visible.replaceAll('\r\n', '\n').split('\n');
    const composer = composerAt(lines, cursorY, cursorX);
    if (composer === undefined) return UNKNOWN;
    // 1.0's framed composer: the footer says whether a turn runs. Nothing above the frame is a dialog of its own (a dialog
    // replaces the composer), and the transcript above it is the agent's words, which may say "select" or "allow".
    const frame = framed(lines, composer.first, cursorY);
    if (frame === 'working') return { working: true, atPrompt: false, composer: null };
    if (frame === 'ready')
      return { working: false, atPrompt: true, composer: { text: composer.text, placeholder: false, pasted: false } };
    // The legacy fallback is for the pre-1.0 layout only: a 1.0-shaped frame (its banner, or a rule above or below the
    // composer) that failed the footer check above — cut off, mid-redraw, or an unknown footer — is never ready.
    if (!PRE_ONE_BANNER.test(visible) || MODERN_BANNER.test(visible)) return UNKNOWN;
    if (RULE.test(lines[composer.first - 1] ?? '') || RULE.test(lines[cursorY + 1] ?? '')) return UNKNOWN;
    if (lines.slice(cursorY + 1).some(line => line.trim() !== '')) return UNKNOWN;
    // A dialog is judged on the screen around the composer, never on the words of the task typed into it.
    if (DIALOG.test(lines.slice(0, composer.first).join('\n'))) return UNKNOWN;
    return { working: false, atPrompt: true, composer: { text: composer.text, placeholder: false, pasted: false } };
  },
};

/** Fixed sentences for the start-up screens GitHub documents or this machine has seen; never a quote of the screen. */
export function copilotStartFailure(screen: string): string | undefined {
  if (/access denied by policy settings/iu.test(screen))
    return 'GitHub Copilot refused this account: the Copilot policy of the organization or plan does not allow the CLI. Use an account with a Copilot seat that allows it.';
  if (/not logged in|no authentication information|authentication required/iu.test(screen))
    return 'GitHub Copilot did not accept the sign-in. Check that the login’s token is a fine-grained token with the Copilot Requests permission.';
  if (/(?:usage|rate) limit|out of (?:ai )?credits|quota exceeded/iu.test(screen))
    return 'GitHub Copilot says this account has run out of its allowance. Wait for it to reset or use another login.';
  if (TRUST.test(screen)) return 'GitHub Copilot is asking whether to trust this folder; answer it in the terminal.';
  return undefined;
}

/**
 * What the footer of an already-masked look at a Copilot 1.0 screen says of the turn, from its last drawn line alone (the Tail has
 * text, no cursor): `working` while a turn runs, `idle` for a footer this file knows as an idle composer's, and `undefined` for
 * anything else (a dialog, a start-up screen, a footer not yet seen), which says nothing either way.
 */
export function copilotFooter(look: string): 'working' | 'idle' | undefined {
  const footer = look
    .replaceAll('\r\n', '\n')
    .split('\n')
    .findLast(line => line.trim() !== '');
  if (footer === undefined) return undefined;
  if (WORKING.test(footer)) return 'working';
  return IDLE_FOOTER.test(footer) ? 'idle' : undefined;
}
