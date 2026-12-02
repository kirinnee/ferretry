import { stripVTControlCharacters } from 'node:util';
import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

/** Every screen this reader does not recognise is unreadable: no composer is guessed and no key is ever sent for it. */
const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };
/** A dialog that waits for a person: not working, not at a prompt, and nothing typed into it. */
const DIALOG: HarnessScreenReading = { working: false, atPrompt: false, composer: null };

const NOT_SIGNED_IN = /you are not logged in|not logged in\. set the kiro_api_key/iu;
const TRUST = /trust this workspace\?/iu;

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
    if (NOT_SIGNED_IN.test(visible) || TRUST.test(visible)) return DIALOG;
    return UNKNOWN;
  },
};

/** Fixed sentences for the start-up screens Kiro shows; never a quote of the screen. */
export function kiroStartFailure(screen: string): string | undefined {
  if (NOT_SIGNED_IN.test(screen))
    return 'Kiro is not signed in. Give this runtime a Kiro API key login (a KIRO_API_KEY), or sign in to Kiro once in this ferret’s own terminal.';
  if (TRUST.test(screen)) return 'Kiro is asking whether to trust this folder; answer it in the terminal.';
  return undefined;
}
