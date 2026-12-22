/**
 * WHAT THE PANEL SAYS. Short plain sentences, titles of two to six words, no jargon: "fingerprint" appears only in the details a
 * person opens to compare with a passkey prompt. Kept in one file so the screens and their tests cannot drift apart.
 */
export const COPY_BUTTON = 'Copy to another machine…';
export const COPY_INTRO =
  'Copy secrets and accounts to a machine this device has paired. Only that machine can open the copy.';

export const COPY_TITLE = 'Copy to another machine';

export const TITLES = {
  expired: 'Time ran out',
  stopped: 'The copy stopped',
} as const;

export const NO_OTHER_MACHINE = 'No other machine is paired with this device.';
export const PAIR_A_MACHINE = 'Pair a machine';
export const MACHINE_HELP = 'Only machines this device has paired are listed.';

export const SEEDS_TICK = 'Copy 2FA codes too';
export const SEEDS_WHY = 'Both machines can then make your login codes.';

export const ALREADY_THERE = 'Already there. Nothing changes there.';
export const NOT_KNOWN_THERE = 'not known if it is there';

export const ACCOUNTS_CAN_NOT_LIST = 'The accounts could not be listed. Secrets can still be copied.';

/** The send step's title says "passkey" only as often as the routes ask: accounts ask on both machines, secrets alone ask here. */
export const sendTitle = (accounts: number): string =>
  accounts > 0 ? 'Confirm with two passkeys' : 'Confirm the copy';
export const stepsLine = (accounts: number, name: string): string =>
  accounts > 0 ? `Once here, then once on ${name}.` : `Confirm here, then save on ${name}.`;
export const arriveAskFirst = (name: string): string => `New accounts on ${name} ask you before a ferret uses them.`;
export const SEND_NOTE = (name: string): string => `Use your passkey. The copy is locked so only ${name} can open it.`;
export const SENT_NOTE = (name: string): string => `Sent and locked. Nothing is saved on ${name} yet.`;
export const SAVE_NOTE = (accounts: number, name: string): string =>
  accounts > 0 ? `Use your passkey again to save it on ${name}.` : `Saves it on ${name}.`;
/** While the save is on its way: leaving the Secrets page would lose the answer (docs/secrets.md). */
export const KEEP_OPEN = 'Keep this page open until it is saved.';
/** Said beside each press of a copy with accounts, and only there: what that press's passkey prompt shows (docs/secrets.md). */
export const PROMPT_SHOWS_OTHER = (name: string): string => `The passkey prompt shows this fingerprint for ${name}:`;
export const PROMPT_SHOWS_THIS = (name: string): string =>
  `The passkey prompt on ${name} shows this fingerprint for this machine:`;
export const SHOW_ALL = 'Show all';
export const SAVED_AS = (handles: string): string => `Saved there as ${handles}.`;
export const NO_MACHINE_TITLE = 'No other machine paired';
export const RAN_OUT = (at: string): string => `It ran out at ${at}. Nothing was copied. Start again.`;

export const TRY_AGAIN_TRUE = (name: string): string =>
  `Check again first. Secrets are safe to copy again: any that ${name} holds are kept. For accounts, look at the list on ${name} first.`;

/** "Copy 3 secrets and 2 accounts to Home Desk." */
export function whatGoesWhere(secrets: number, accounts: number, name: string): string {
  const part = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
  const things = [
    secrets > 0 ? part(secrets, 'secret', 'secrets') : '',
    accounts > 0 ? part(accounts, 'account', 'accounts') : '',
  ].filter(text => text !== '');
  return `Copy ${things.join(' and ')} to ${name}.`;
}
