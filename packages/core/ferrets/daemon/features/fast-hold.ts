import { randomUUID } from 'node:crypto';
import type { FerretId } from '../../contract/index.ts';
import { heldNotice } from '../lib/ferret-settings/index.ts';
import type { FerretsContext } from './types.ts';

/**
 * Tells the owner, through Asks, that a ferret asked to turn fast mode on: a notice about the ferret, kept current while it is
 * open (a second ask is the same item). Throws when Asks could not take it. Both the settings service and the runtime control
 * hold a ferret's fast-on ask for the owner, so the one notice lives here.
 */
export async function raiseFastHeld(f: FerretsContext, ferret: FerretId, caller: FerretId | undefined): Promise<void> {
  await f.needs.asks.notify(heldNotice(ferret, caller, f.kernel.identity.binaries.client), {
    requestId: `ferret-settings.hold:${randomUUID()}`,
    raiseKey: `ferret-settings.fast:${ferret}`,
    mode: 'standing',
  });
}
