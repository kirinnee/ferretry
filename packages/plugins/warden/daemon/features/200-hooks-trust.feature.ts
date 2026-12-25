import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { ferretInventory } from '../dialogs.ts';
import { DIALOG_CLEAR_REF } from '../lib/dialog-clear.ts';
import { HOOKS_REVIEW_KIND, HooksTrust } from '../lib/hooks-trust.ts';
import { type WardenContext, type WardenBindings, WARDEN_DIALOG_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** Where this feature remembers its attempts to leave the review screen (the dialog clear in `080-prompts` has its own). */
export const HOOKS_CLEAR_REF = 'warden:hooks-trust-clear';

function register({
  kernel,
  ferrets,
  machineNotices,
  fleetNow,
  currentConfig,
  configStore,
  nowMs,
  late,
}: Pick<
  WardenContext,
  'kernel' | 'ferrets' | 'machineNotices' | 'fleetNow' | 'currentConfig' | 'configStore' | 'nowMs'
> & {
  readonly late: Pick<WardenBindings, 'newDialogClear'>;
}) {
  // THE ONE PATH for Codex's own "Hooks need review" screen (`lib/hooks-trust.ts`); `080-prompts` skips it entirely. Warden never
  // answers that screen with a yes and never writes a trust mark. Quiet when Warden is off, as the dialog look is.
  let isStopped: () => boolean = () => true;
  // Its OWN clearer, with its own attempt memory: what `080-prompts` remembers about the screens it clears is never this one's.
  let dialogClear: ReturnType<WardenBindings['newDialogClear']> | undefined;
  const trust = new HooksTrust({
    armed: () => !isStopped(),
    notices: machineNotices,
    journal: (type, data) => kernel.log.info(type, data),
    nowMs,
  });

  const look = async (): Promise<void> => {
    // With nothing of warden.yaml in effect it presses no key here either, as when it is off.
    const enabled = (await currentConfig()).enabled && configStore.unread() === undefined;
    // The ferrets whose screen could NOT be read are named apart from the ones that showed none: only a successful read may end a receipt.
    const inventory = enabled ? await ferretInventory(ferrets, fleetNow) : undefined;
    const watched = (inventory?.dialogs ?? []).filter(each => each.dialog.kind === HOOKS_REVIEW_KIND);
    const unreadable = inventory?.unreadable ?? [];
    // Quiet when Warden is off: nothing was read, so nothing is forgotten either.
    if (inventory === undefined) return;
    const screens = await Promise.all(
      watched.map(async each => ({
        ferret: each.sessionId,
        login: (await ferrets.get(each.sessionId as FerretId).catch(() => undefined))?.login,
        autonomous: each.mode === 'auto',
      })),
    );
    const declinable = new Set(await trust.look(screens));
    // A ferret you drive is never pressed on this screen. An autonomous one is declined only once its login's ask stands.
    const toDecline = watched.filter(each => declinable.has(each.sessionId));
    // What was read, successfully, to show NO review screen on a ferret ends that ferret's receipt (a failed read ends nothing).
    // This runs on every look, an empty one included, so a new episode of the same screen never inherits an old receipt.
    if (isStopped()) return;
    // A screen `080-prompts` keyed before this feature took the hooks review over is keyed (its receipt is under the shared ref).
    dialogClear ??= late.newDialogClear(HOOKS_CLEAR_REF, () => !isStopped(), DIALOG_CLEAR_REF);
    await dialogClear.clear([], watched, unreadable);
    // One screen at a time. The feature is asked whether it is still armed right before EVERY key, inside the guarded key itself
    // (`armed`), so a clear already under way presses nothing once Warden disarms. Every screen that still stands is named, so the
    // receipt of one is never discarded by the clear of another: an unchanged screen is never keyed twice, across a restart too.
    for (const each of toDecline) {
      if (isStopped()) break;
      await dialogClear.clear([each], watched, unreadable);
    }
  };

  return {
    bindings: {},
    lifecycleOrder: 98,
    arm: (stopped: () => boolean) => {
      isStopped = stopped;
      let looking = false;
      return {
        stopTick: kernel.clock.every(milliseconds(WARDEN_DIALOG_TICK_SECONDS * 1000), () => {
          if (stopped() || looking) return;
          looking = true;
          void look()
            .catch(error => kernel.log.warn('warden: a hooks trust look failed', { error: String(error) }))
            .finally(() => {
              looking = false;
            });
        }),
      };
    },
  };
}

export default {
  id: 'hooks-trust',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
