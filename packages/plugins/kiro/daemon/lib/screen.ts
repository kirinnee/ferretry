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
 * The signed-in TUI has not been captured (it needs a Kiro account), so this reader recognises only the two screens measured
 * on 3.8.1 when signed out — `You are not logged in. Login now?` with Yes/No — and the documented workspace-trust question,
 * and calls them dialogs. Everything else is unreadable: no composer is guessed, so Conversation sends nothing until a real
 * capture lands with the API-key sign-in (README: Known gaps).
 */
export const kiroScreen: HarnessScreenReader = {
  key: 'kiro',
  read({ visible, attributed }) {
    if (attributed !== undefined && stripVTControlCharacters(attributed) !== visible) return UNKNOWN;
    const loginEnded = kiroLoginEnded(visible);
    const reading = NOT_SIGNED_IN.test(visible) || TRUST.test(visible) ? DIALOG : UNKNOWN;
    return loginEnded === undefined ? reading : { ...reading, loginEnded };
  },
};

/** Fixed sentences for the start-up screens Kiro shows; never a quote of the screen. */
export function kiroStartFailure(screen: string): string | undefined {
  if (NOT_SIGNED_IN.test(screen))
    return 'Kiro is not signed in. Give this runtime a Kiro API key login (a KIRO_API_KEY), or sign in to Kiro once in this ferret’s own terminal.';
  if (TRUST.test(screen)) return 'Kiro is asking whether to trust this folder; answer it in the terminal.';
  return undefined;
}
