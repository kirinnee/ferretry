import type { PairingCodeMintResponse } from '../../../contract/index.ts';
import { renderRemaining, spellCode } from './render.ts';

/** The command a Tail host runs on ITS machine to redeem the code (the daemon's own binary, `fyd`). */
const LINK_COMMAND = 'fyd tails link';

/** Said instead of a code when another machine could not redeem one: a live code nobody can use is not shown. */
const HOST_UNREACHABLE =
  'Another machine cannot link to this one: it takes direct connections from its own machine only, and no relay it dials could be named. Check `fy daemon status` for the relay, then run this again. No host code is shown.';

/** Said instead of a code when a value the command would carry could act on the terminal it is read or pasted in. */
const UNPRINTABLE =
  'The command cannot be shown: the address, relay or fingerprint this daemon reported holds a control character. Check the carriers in the daemon’s configuration, then run this again. No host code is shown.';

/** One word of a POSIX shell, whatever it holds: an apostrophe closes the quote, is escaped, and opens it again. */
const shellWord = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

const printableValues = (mint: PairingCodeMintResponse, ownRelay: string | undefined): boolean =>
  ![mint.daemonUrl, mint.daemonId, ownRelay].some(value => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value ?? ''));

/**
 * Whether another machine can redeem this mint: the daemon publishes an address another machine may dial, or it is on the
 * hosted relay (which the host finds for itself), or on a relay of the owner's own that the command can name.
 */
export function hostCanRedeem(mint: PairingCodeMintResponse, ownRelay: string | undefined): boolean {
  if (mint.daemonUrl === undefined || !printableValues(mint, ownRelay)) return false;
  return mint.reach === 'any-device' || mint.discoveredRelayUrl !== undefined || ownRelay !== undefined;
}

/**
 * The screen of `fy pair --host`: a command to paste on ANOTHER machine, not a QR to scan. A Tail host is a program on a
 * server, so there is nobody to point a camera. The command carries what the host needs to find and PIN this daemon (its
 * fingerprint and the code, the facts the QR's link does); the code is also shown, to read aloud. The address is carried only
 * when another machine may dial it (a loopback one would dial the host itself), and the relay only when it is the owner's own:
 * the hosted one is read from the directory on the other machine.
 * It says what the host will be able to do (`tails.link` only) before the command, and that the code works
 * once and for two minutes, as every pairing code does.
 */
export function renderHostInvitation(mint: PairingCodeMintResponse, remainingMs: number, ownRelay?: string): string {
  if (!printableValues(mint, ownRelay)) return UNPRINTABLE;
  if (!hostCanRedeem(mint, ownRelay)) return HOST_UNREACHABLE;
  const address = mint.reach === 'any-device' ? ` --url ${shellWord(mint.daemonUrl ?? '')}` : '';
  const relay = ownRelay === undefined ? '' : ` --relay ${shellWord(ownRelay)}`;
  return [
    'Pair a Tail host. It will be able to LINK to this machine and nothing else: no fleet, terminals, browsers, files or secrets.',
    '',
    `On the other machine, run:\n\n  ${LINK_COMMAND} ${mint.code}${address}${relay} --fingerprint ${shellWord(mint.daemonId)}`,
    '',
    `Code: ${mint.code}   (said aloud: ${spellCode(mint.code)})`,
    `Expires in ${renderRemaining(remainingMs)}; the code works once. Revoke the host any time in Settings › Machines.`,
  ].join('\n');
}
