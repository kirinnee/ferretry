import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

/** Every screen this reader does not recognise is unreadable: no composer is guessed and no key is ever sent for it. */
const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

/**
 * Best-effort empty-composer fallback until the owner captures a signed-in TUI. Require Copilot's banner,
 * an empty prompt row and the cursor at its input column; never infer a placeholder from words.
 * Trust/dialog screens stay unreadable. The real CLI's layout remains an owner-sign-in validation gap.
 */
const TRUST = /confirm folder trust|do you trust the files in this folder/iu;
export const copilotScreen: HarnessScreenReader = {
  key: 'copilot',
  read({ visible, attributed, cursorX, cursorY }) {
    if (TRUST.test(visible)) return { working: false, atPrompt: false, composer: null };
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    if (!/GitHub Copilot/u.test(visible) || /choose|select|confirm|allow|permission|sign in|log in/iu.test(visible))
      return UNKNOWN;
    const lines = visible.replaceAll('\r\n', '\n').split('\n');
    if (cursorY === undefined || cursorX !== 2 || !/^[>❯] ?$/u.test(lines[cursorY] ?? '')) return UNKNOWN;
    if (lines.slice(cursorY + 1).some(line => line.trim() !== '')) return UNKNOWN;
    return { working: false, atPrompt: true, composer: { text: '', placeholder: false, pasted: false } };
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
