import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { ferretInventory } from './dialogs.ts';
import type { DialogInventory, WardenFleetSession } from './lib/index.ts';

/**
 * The harness screen that says a login ended (Claude's "time limit" line, Codex's sign-in prompt). It is the login's
 * fact, not a ferret's own trouble: ONE notice per login says so (Logins' notices), and the Warden moves or resumes the
 * ferret by rule (`auto-move-service.ts`). So the dialog watch and the clear never touch it, and the owner-hold read never
 * mistakes it for a screen the owner is answering — it would hold the very move that gets the ferret off the dead login,
 * and the resume that brings it back once the login is alive again.
 */
const LOGIN_ENDED_DIALOG = 'login-ended';

/**
 * The dialogs the watch and the clear look at: every parked ferret's, except one parked on a dead login, and except a screen that a
 * command of the harness opened (`/model`): whoever opened it is reading it, so it is no notice at the first look, is never offered to
 * be taught, and no rule closes it under their hands. Left open, it is Conversation's one item after a minute.
 */
export async function watchableDialogs(
  ferrets: Pick<FerretsApi, 'prompt'>,
  fleet: () => Promise<readonly WardenFleetSession[]>,
): Promise<DialogInventory> {
  const inventory = await ferretInventory(ferrets, fleet);
  return {
    dialogs: inventory.dialogs.filter(
      watched => watched.dialog.kind !== LOGIN_ENDED_DIALOG && watched.commandScreen !== true,
    ),
    unreadable: inventory.unreadable,
  };
}

/** The dialog the owner-hold read sees: a dead-login screen is not something of the owner's, so it is not a hold. */
export function ownerFacingDialog<T>(dialog: T): T | undefined {
  const kind = typeof dialog === 'object' && dialog !== null && 'kind' in dialog ? dialog.kind : undefined;
  return kind === LOGIN_ENDED_DIALOG ? undefined : dialog;
}
