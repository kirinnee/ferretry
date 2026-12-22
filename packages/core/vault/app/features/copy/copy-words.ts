/**
 * WHAT THE PANEL SAYS. Short plain sentences, titles of two to six words, no jargon: "fingerprint" appears only in the details a
 * person opens to compare with a passkey prompt. Kept in one file so the screens and their tests cannot drift apart.
 */
export const COPY_BUTTON = 'Copy to another machine…';
export const COPY_INTRO =
  'Copy secrets and accounts to a machine this device has paired. Nothing is shown; it travels sealed.';

export const TITLES = {
  machine: 'Pick a machine',
  choose: 'Choose what to copy',
  send: 'Send and save',
  done: 'Copied',
  partway: 'Copied part-way',
  unknown: 'Not known yet',
  expired: 'The offer ran out',
  stopped: 'The copy stopped',
} as const;

export const NO_OTHER_MACHINE = 'No other machine is paired with this device.';
export const PAIR_A_MACHINE = 'Pair a machine';
export const MACHINE_HELP = 'Only machines this device has paired are listed.';

export const SEEDS_TICK = 'Copy 2FA codes too';
export const SEEDS_WHY = 'The codes will then be made on both machines.';

export const ALREADY_THERE = 'already there, will be kept';
export const NOT_KNOWN_THERE = 'not known if it is there';

export const ACCOUNTS_CAN_NOT_LIST = 'The accounts could not be listed. Secrets can still be copied.';

export const TWO_PRESSES = 'This takes two presses.';
export const ARRIVE_ASK_FIRST = 'New accounts arrive set to Ask first.';

/** "Copy 3 secrets and 2 accounts to Home Desk." */
export function whatGoesWhere(secrets: number, accounts: number, name: string): string {
  const part = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
  const things = [
    secrets > 0 ? part(secrets, 'secret', 'secrets') : '',
    accounts > 0 ? part(accounts, 'account', 'accounts') : '',
  ].filter(text => text !== '');
  return `Copy ${things.join(' and ')} to ${name}.`;
}
