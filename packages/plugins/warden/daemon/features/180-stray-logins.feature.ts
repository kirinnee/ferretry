import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { StateMachineMembers } from '../adapters/index.ts';
import { WardenStrayLogins } from '../lib/stray-logins.ts';
import { failingLogins, loginRenewer } from '../stray-logins.ts';
import { type WardenContext, type WardenBindings, scalars, WARDEN_COACH_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  ferrets,
  nowIso,
  remedies,
  fleetNow,
  ladderHeld,
  boundedHold,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'host' | 'kernel' | 'ferrets' | 'nowIso' | 'remedies' | 'fleetNow' | 'ladderHeld' | 'boundedHold' | 'currentConfig'
> & { readonly late: Pick<WardenBindings, 'service' | 'loop'> }) {
  // ── stray logins: a failure the refresher did not renew ahead (`stray-logins.ts`): renew once, then tell the ferret once ──
  const strayLogins = new WardenStrayLogins({
    allowed: async () => {
      const config = await currentConfig();
      return { enabled: config.enabled, mayNudge: config.mayActAlone.nudge };
    },
    paused: () => kernel.loop?.machineHold?.().shedOptional === true,
    renewer: loginRenewer(() => host.logins?.()),
    failing: async () =>
      await failingLogins({
        ferrets,
        fleet: fleetNow,
        logins: () => host.logins?.(),
        runtimes: () => host.runtimes?.(),
      }),
    known: async () =>
      (await ferrets.rosterComplete?.()) === true
        ? new Set<string>((await ferrets.list()).map(ferret => ferret.id))
        : undefined,
    live: async id => {
      const ferret = await ferrets.get(id as FerretId);
      return ferret !== undefined && ferret.state !== 'stopped';
    },
    held: async id => await boundedHold(ladderHeld(id)),
    tell: async (ferret, message, sendId) => {
      if (remedies.nudgeReceipt === undefined) throw new Error('the word cannot be sent');
      await remedies.nudgeReceipt(ferret, message, sendId);
    },
    // The Activity line is a read-modify-write of the sweep's own state file: it runs in the sweep's chain, never beside it.
    noted: async (sessionId, outcome) =>
      await late.loop.exclusive(
        async () =>
          await late.service.noteAct({
            at: nowIso(),
            sessionId,
            action: 'nudge',
            outcome,
            by: 'warden',
            actor: 'auto',
            detail: 'Its login was renewed, so it was asked to retry its last step.',
          }),
      ),
    memory: new StateMachineMembers(kernel.state, 'warden:stray-logins'),
    record: (type, data) => kernel.log.info(type, scalars(data)),
  });

  return {
    bindings: { strayLogins },
    lifecycleOrder: 5,
    arm: (stopped: () => boolean) => {
      // Its own tick, one at a time: a renewal can take a while, and the dialog look never waits for it.
      let looking = false;
      const look = async (): Promise<void> => {
        if (looking || stopped()) return;
        looking = true;
        try {
          await strayLogins.look();
        } catch (error) {
          kernel.log.warn('warden: a stray-login look failed', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      const stopTick = kernel.clock.every(milliseconds(WARDEN_COACH_TICK_SECONDS * 1000), () => void look());

      return { stopTick };
    },
  };
}

export default {
  id: 'stray-logins',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
