import type { PairingCodeMintResponse } from '../../../contract/index.ts';
import { renderRemaining, spellCode } from './render.ts';

/** The command a Tail host runs on ITS machine to redeem the code (the daemon's own binary, `fyd`). */
const LINK_COMMAND = 'fyd tails link';

/**
 * The screen of `fy pair --host`: a link to paste on ANOTHER machine, not a QR to scan. A Tail host is a program on a
 * server, so there is nobody to point a camera. The link carries what the host needs to find and PIN this daemon (its
 * address, the code and its fingerprint, as the QR's does); the code is also shown, for a host that is given the address
 * another way. It says what the host will be able to do (`tails.link` only) before the command, and that the code works
 * once and for two minutes, as every pairing code does.
 */
export function renderHostInvitation(mint: PairingCodeMintResponse, remainingMs: number): string {
  const command =
    mint.pairUrl === undefined
      ? 'This machine publishes no address a host could dial, so there is no link to hand out. The code is still live.'
      : `On the other machine, run:\n\n  ${LINK_COMMAND} '${mint.pairUrl}'`;
  return [
    'Pair a Tail host. It will be able to LINK to this machine and nothing else: no fleet, terminals, browsers, files or secrets.',
    '',
    command,
    '',
    `Code: ${mint.code}   (said aloud: ${spellCode(mint.code)})`,
    `Expires in ${renderRemaining(remainingMs)}; the code works once. Revoke the host any time in Settings › Machines.`,
  ].join('\n');
}
