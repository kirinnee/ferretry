import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

/** Every screen this reader does not recognise is unreadable: no composer is guessed and no key is ever sent for it. */
const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/**
 * Best-effort composer reading until the owner captures a signed-in TUI. Require Copilot's banner and
 * the cursor on a prompt row at its input column (empty) or at the end of the typed text (filled), with
 * nothing drawn below; never infer a placeholder from words. Filled composers are what composer-fill
 * must read to prove a typed task landed. Trust/dialog screens stay unreadable. The real CLI's layout
 * remains an owner-sign-in validation gap.
 */
const TRUST = /confirm folder trust|do you trust the files in this folder/iu;
const DIALOG = /choose|select|confirm|allow|permission|sign in|log in/iu;
const PROMPT = /^[>❯](?: (.*))?$/u;
const INPUT_COLUMN = 2;
const ASCII = /^[\x20-\x7e]*$/u;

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
    if (TRUST.test(visible)) return { working: false, atPrompt: false, composer: null };
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    if (!/GitHub Copilot/u.test(visible)) return UNKNOWN;
    if (cursorY === undefined || cursorX === undefined || cursorX < INPUT_COLUMN) return UNKNOWN;
    const lines = visible.replaceAll('\r\n', '\n').split('\n');
    if (lines.slice(cursorY + 1).some(line => line.trim() !== '')) return UNKNOWN;
    const composer = composerAt(lines, cursorY, cursorX);
    if (composer === undefined) return UNKNOWN;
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
