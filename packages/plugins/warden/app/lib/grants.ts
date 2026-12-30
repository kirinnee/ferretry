/**
 * What this device may do with the Warden, read from Gate's grants (`GET /v1/grants`, a core route every caller may
 * read, because a restricted screen has to say why it is restricted). The answer is parsed with Gate's own
 * `GrantsViewSchema`; only the `use` axis is kept: whether `warden.use` is open and, when it is not, why.
 */

import { type CapabilityGrantView, GrantsViewSchema } from '@ferretry/core-gate/contract';
import { GRANTS_ROUTE } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';

export interface GrantsView {
  readonly capabilities: readonly Pick<CapabilityGrantView, 'capability' | 'use' | 'useRefusal'>[];
}

/** The grants as the Warden reads them, through the client of the daemon in question. */
export const readGrants = async (client: Pick<PluginClient, 'call'>): Promise<GrantsView> => {
  const view = GrantsViewSchema.parse(await client.call<unknown>(GRANTS_ROUTE));
  return {
    capabilities: view.capabilities.map(row => ({
      capability: row.capability,
      use: row.use,
      useRefusal: row.useRefusal,
    })),
  };
};

/**
 * Whether the next LOOSENING save from this device will ask for a passkey now: the machine governs this caller and the call did not arrive
 * on the host (each such act is asked for its own passkey). Read BEFORE the press so the page can say it at once; `false` when it cannot be read (the
 * save then says what happened, as before). `hasPasskey` is this device's own passkey list (`GET /v1/passkeys`, readable without an unlock):
 * it decides which sentence is said, never whether one is.
 */
const PasskeysSchema = z.looseObject({ passkeys: z.array(z.unknown()) });

export interface PasskeyAhead {
  readonly asked: boolean;
  /** Whether this device holds a passkey; absent when that could not be read. */
  readonly hasPasskey?: boolean | undefined;
  /** The three facts the answer rests on (booleans only), for the page's own marker: an owner can read WHY a line is or is not there. */
  readonly seen: string;
}

export const readPasskeyAsked = async (client: Pick<PluginClient, 'call'>): Promise<PasskeyAhead> => {
  try {
    const view = GrantsViewSchema.parse(await client.call<unknown>(GRANTS_ROUTE, { quiet: true }));
    const hasPasskey = await client
      .call<unknown>('GET /v1/passkeys', { quiet: true })
      .then(reply => PasskeysSchema.parse(reply).passkeys.length > 0)
      .catch(() => undefined);
    return {
      hasPasskey,
      // A governed device that is not at the host is asked for a passkey for EACH loosening act, whether or not it holds a recent unlock:
      // a freshly paired device reads steppedUp=true and was still asked (walked). So the unlock window is not part of the test.
      asked: view.governed && !view.hostLocal,
      seen: `governed=${String(view.governed)} host=${String(view.hostLocal)} steppedUp=${String(view.steppedUp)} passkey=${hasPasskey === undefined ? 'unknown' : String(hasPasskey)}`,
    };
  } catch {
    return { asked: false, seen: 'unreadable' };
  }
};
