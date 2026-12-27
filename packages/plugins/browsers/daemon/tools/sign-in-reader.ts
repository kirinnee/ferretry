import type { ActRunner } from '@ferretry/kernel/contract';

/**
 * THE ONLY ACT RUNNER A SIGN-IN RUN'S DRIVE READS THROUGH. The kernel stamps everything outside a tool call as the FERRET's, and
 * the drive starts inside the ferret's own call: through `kernel.act` the Vault's lock (a value is typed, the tab is closed to
 * the ferret) would refuse the drive's every read and each sign-in would end "unclear". The drive is the machine's own reader, not
 * the ferret: it runs a `read` straight away (the page action has its own queue and guard) and REFUSES every other op, so that
 * "the drive presses and types nothing" is true by construction and not by care.
 */
export const signInReader: ActRunner = async (_target, op, work) => {
  if (op !== 'read') return { ok: false, error: { refused: 'held' } };
  // The structure of the page (boxes, roles, the address): never a typed value, so a masked read is all the drive asks for.
  return { ok: true, value: await work({ answer: 'allow-masked', actor: 'owner-tools' }) };
};
