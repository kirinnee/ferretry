/**
 * THE ACCOUNT SWITCH, IN WORDS (W1-10; owner ruling 17 Dec): one plain sentence per setting, in the order the design
 * page lists them. Pure: the screen draws these and the daemon decides nothing from them.
 */
import { grantRefusalNotice } from '../shell.tsx';
import type { AccountSwitch } from '../../contract/wire.ts';

export interface SwitchOption {
  readonly id: AccountSwitch;
  readonly title: string;
  /** What happens, in one sentence. */
  readonly value: string;
}

export const SWITCH_OPTIONS: readonly SwitchOption[] = [
  { id: 'auto', title: 'Use automatically', value: 'Ferrets sign in with this account and never ask you.' },
  { id: 'ask-first', title: 'Ask first', value: 'A ferret asks for one yes from you before it signs in.' },
  { id: 'never', title: 'Never', value: 'Ferrets never use this account. You still can.' },
];

/** Turning it to Use automatically is the only choice that takes your passkey; the others only narrow. */
export const SWITCH_PASSKEY_NOTE = 'Use automatically asks for your passkey once. Ask first and Never never do.';

/** The switch is stored now and read by the matcher only: no real fill follows it yet (W1-12a / W1-13), and the screen says so. */
export const SWITCH_SAVED_NOTE = 'Saved now; ferrets start following it in a coming update.';

/** The choice beside Use automatically (W1-19): what it lets a ferret do, what it costs, and when it can change. */
export const CODES_HERE_TITLE = 'Codes made here';
export const CODES_HERE_VALUE = 'Ferretry types the codes its saved seed makes, so a sign-in can finish alone.';
export const CODES_HERE_BEFORE_NOTE =
  'Part of the same passkey as Use automatically: choose it before you turn that on.';
export const CODES_HERE_AFTER_NOTE =
  'Untick to stop typing codes (no passkey). To add them again, turn Use automatically off and on.';

/** A refused or failed write, in fixed words: a grant refusal says so, anything else says nothing changed. Never an echo. */
export const switchFailureWords = (error: unknown): string =>
  grantRefusalNotice(error)?.guidance.explanation ?? 'Could not change that. Nothing changed.';
