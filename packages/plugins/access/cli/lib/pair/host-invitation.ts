import type { PairingCodeMintResponse } from '../../../contract/index.ts';
import { renderRemaining, spellCode } from './render.ts';

/** The command a Tail host runs on ITS machine to redeem the code (the daemon's own binary, `fyd`). */
const LINK_COMMAND = 'fyd tails link';

/** Said instead of a code when another machine could not redeem one: a live code nobody can use is not shown. */
const HOST_UNREACHABLE =
  'Another machine cannot link to this one yet: the host link has no relay dial, and this daemon takes direct connections from its own machine only. No host code is shown.';

/**
 * The screen of `fy pair --host`: a command to paste on ANOTHER machine, not a QR to scan. A Tail host is a program on a
 * server, so there is nobody to point a camera. The command carries what the host needs to find and PIN this daemon (its
 * address, the code and its fingerprint, the facts the QR's link does); the code is also shown, to read aloud.
 * It says what the host will be able to do (`tails.link` only) before the command, and that the code works
 * once and for two minutes, as every pairing code does. An address only this machine can dial gets one sentence instead.
 */
export function renderHostInvitation(mint: PairingCodeMintResponse, remainingMs: number): string {
  if (mint.reach !== 'any-device') return HOST_UNREACHABLE;
  return [
    'Pair a Tail host. It will be able to LINK to this machine and nothing else: no fleet, terminals, browsers, files or secrets.',
    '',
    `On the other machine, run:\n\n  ${LINK_COMMAND} ${mint.code} --url '${mint.daemonUrl}' --fingerprint '${mint.daemonId}'`,
    '',
    `Code: ${mint.code}   (said aloud: ${spellCode(mint.code)})`,
    `Expires in ${renderRemaining(remainingMs)}; the code works once. Revoke the host any time in Settings › Machines.`,
  ].join('\n');
}
