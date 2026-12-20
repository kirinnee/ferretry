import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { StateListedNotices } from '../adapters/index.ts';
import { ferretDialogs } from '../dialogs.ts';
import { HOOKS_REVIEW_KIND, HooksTrust } from '../lib/hooks-trust.ts';
import { type WardenContext, WARDEN_DIALOG_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  kernel,
  ferrets,
  machineNotices,
  fleetNow,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'machineNotices' | 'fleetNow'>) {
  // ONE ask per login about Codex's own "Hooks need review" screen (`lib/hooks-trust.ts`). Warden never answers that
  // screen and never writes a trust mark; a login or a trust it cannot read asks nothing.
  const trust = new HooksTrust({
    loginOf: async ferret => (await ferrets.get(ferret as FerretId))?.login,
    notices: machineNotices,
    listed: new StateListedNotices(kernel.state),
    journal: (type, data) => kernel.log.info(type, data),
  });
  const hooksSeen = (ferret: string): void => {
    if (ferret !== '') void trust.seen(ferret).catch(() => undefined);
  };
  const port: Partial<WardenApi> = {
    hookReported: ferret => void trust.reported(ferret).catch(() => undefined),
  };

  // A ferret you drive is never pressed on this screen, so it stands: its own look finds it.
  const look = async (): Promise<void> => {
    for (const watched of await ferretDialogs(ferrets, fleetNow))
      if (watched.dialog.kind === HOOKS_REVIEW_KIND) hooksSeen(watched.sessionId);
  };

  return {
    bindings: { hooksSeen },
    port,
    lifecycleOrder: 98,
    arm: (stopped: () => boolean) => ({
      stopTick: kernel.clock.every(milliseconds(WARDEN_DIALOG_TICK_SECONDS * 1000), () => {
        if (!stopped()) void look().catch(() => undefined);
      }),
    }),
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
