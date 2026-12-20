import type { FerretId } from '@ferretry/kernel/contract';
import type { BrowserClearedSignIn, BrowserMachineSignInAnswer } from '../../contract/port.ts';
import type { PageLifetime } from '../pages/lifetime.ts';
import type { LoginRecovery } from './recovery.ts';
import type { RecoveryControl } from './recovery-page.ts';

/**
 * THE MACHINE'S OWN WINDOW (W1-14, design "The sign_in tool"): when Accounts has cleared a sign-in, Ferretry opens its OWN page
 * in the profile, runs the existing recovery on it, and closes it. It never reads, presses or types into a page the ferret holds.
 *
 * - The page is the ferret's session's (so the Vault's card names the ferret and the switches are the ferret's own) but is opened
 *   `local`, not by the agent: it is not the ferret's page, and the ferret's page list does not show it.
 * - It is opened in the profile Accounts named and nowhere else; the recovery itself refuses a page whose live profile is not that
 *   identity, and takes the profile's login turn (Accounts' lock) and releases it.
 * - `signed-in` is only what the recovery verified with the identity observer since it began. A page with no login showing proves
 *   nothing, so it is `stopped`. Anything it cannot do is `stopped` with a fixed sentence (and the page handed to the owner when a
 *   passkey or verification is asked), never a guess.
 * - The window closes when the whole recovery is over: at once, or after the owner's request settles.
 */

/** The name the machine's page carries; a second sign-in on the same ferret while one is under way finds the name taken and stops. */
export const MACHINE_WINDOW = 'machine-sign-in';

export interface MachineWindowPorts {
  /** "What agents may control › Browsers" for this ferret, asked live. */
  readonly allowed: (ferret: string) => Promise<boolean>;
  /** Opens the machine's page at `url` in `identity` under the ferret's session; its id, or `undefined` when none opened. */
  readonly open: (ask: {
    readonly ferret: string;
    readonly identity: string;
    readonly url: string;
  }) => Promise<{ readonly id: string; readonly lifetime: PageLifetime | undefined } | undefined>;
  /** Closes that page; it never throws. */
  readonly close: (ferret: string, page: string) => Promise<void>;
  readonly control: (ferret: string, page: string, lifetime: PageLifetime | undefined) => RecoveryControl;
  readonly recovery: Pick<LoginRecovery, 'signIn'>;
}

const stopped = (why: string): BrowserMachineSignInAnswer => ({ status: 'stopped', why });

const OFF =
  'The owner has turned off "What agents may control › Browsers", so the machine cannot open a window to sign in.';
const NO_PAGE = 'The browser opened no window to sign in. Try again, or ask the owner to sign in.';
const NO_LOGIN =
  'The machine opened its own window but no login was showing, so it cannot confirm anything was signed in. Open the site and read the page.';
const FAILED =
  'The machine could not finish the sign-in in its own window. Nothing more was typed. Read the page, or ask the owner.';

export async function machineSignIn(
  ports: MachineWindowPorts,
  ask: {
    readonly ferret: FerretId | string;
    readonly profile: string;
    readonly host: string;
    readonly cleared: BrowserClearedSignIn;
  },
): Promise<BrowserMachineSignInAnswer> {
  const { ferret, profile, host, cleared } = ask;
  let url: URL;
  try {
    url = new URL(`https://${host}/`);
  } catch {
    return stopped(FAILED);
  }
  if (url.host !== host.toLowerCase()) return stopped(FAILED);
  if (!(await ports.allowed(ferret).catch(() => false))) return stopped(OFF);
  let page: Awaited<ReturnType<MachineWindowPorts['open']>>;
  try {
    page = await ports.open({ ferret, identity: profile, url: url.href });
  } catch {
    return stopped(FAILED);
  }
  if (page === undefined) return stopped(NO_PAGE);
  const closing = async (): Promise<void> => await ports.close(ferret, (page as { id: string }).id);
  try {
    const result = await ports.recovery.signIn(
      { sessionId: ferret, page: page.id, identity: profile, from: url.host, origin: url.origin, cleared },
      ports.control(ferret, page.id, page.lifetime),
      closing,
    );
    switch (result.kind) {
      case 'signed-in':
        return { status: 'signed-in' };
      case 'waiting':
        return { status: 'waiting', request: result.request as string };
      case 'nothing':
        return stopped(NO_LOGIN);
      case 'stopped':
        return stopped(result.say ?? FAILED);
    }
  } catch {
    await closing().catch(() => undefined);
    return stopped(FAILED);
  }
}
