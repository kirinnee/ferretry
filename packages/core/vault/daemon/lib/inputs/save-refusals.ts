import type { InputRequest } from './wire.ts';

/**
 * WHAT IS NEVER KEPT FROM A CARD. A computer's own password (what `sudo`, `su`, `doas` and `ssh` ask for) and a disk's
 * passphrase open the machine itself, not a service, so no card offers to save one and a deliver that asks for it types nothing
 * (docs/input-requests.md, "A sign-in is one request"). Only a PROVED program counts (the reader's, never the ferret's word:
 * `matchKey` is `program@host`), so a prompt that merely calls itself `sudo` is not refused here; it is not offered a one-tap
 * either. What the owner made by hand in Accounts stays as it is, and a saved one still fills.
 */
const NEVER_SAVED = new Set(['sudo', 'su', 'doas', 'ssh', 'scp', 'sftp', 'cryptsetup', 'veracrypt', 'fdesetup']);

/** The fixed sentence a refused save says; nothing was typed. */
export const NEVER_SAVED_SENTENCE =
  'A computer’s own password (sudo, su, doas, ssh or a disk) is never saved, so nothing was typed. Send it without saving.';

/** Whether this card is for a password that is never saved. */
export function neverSaved(held: { readonly matchKey?: string | undefined; readonly request: InputRequest }): boolean {
  if (held.request.target.kind !== 'terminal' || held.matchKey === undefined) return false;
  const program = held.matchKey.split('@')[0]?.toLowerCase();
  return program !== undefined && NEVER_SAVED.has(program);
}
