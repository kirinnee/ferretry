import { milliseconds } from '@ferretry/std';
import { StateMachineMembers } from '../adapters/index.ts';
import { WardenStrayLogins } from '../lib/stray-logins.ts';
import { currentStrayTarget, failingLogins, knownStrayLogins, loginRenewer } from '../stray-logins.ts';
import { type WardenContext, scalars, WARDEN_COACH_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  host,
  kernel,
  ferrets,
  fleetNow,
  currentConfig,
}: Pick<WardenContext, 'host' | 'kernel' | 'ferrets' | 'fleetNow' | 'currentConfig'>) {
  const reads = { ferrets, logins: () => host.logins?.(), runtimes: () => host.runtimes?.() };
  const strayLogins = new WardenStrayLogins({
    allowed: async () => {
      const config = await currentConfig();
      return { enabled: config.enabled, mayNudge: config.mayActAlone.nudge };
    },
    paused: () => kernel.loop?.machineHold?.().shedOptional === true,
    renewer: loginRenewer(reads.logins),
    failing: async () => await failingLogins({ ...reads, fleet: fleetNow }),
    known: async () =>
      (await ferrets.rosterComplete?.()) === true
        ? new Set<string>((await ferrets.list()).map(ferret => ferret.id))
        : undefined,
    knownLogins: async () => await knownStrayLogins(reads.logins()),
    current: async id => await currentStrayTarget(reads, id),
    held: async () => 'retry delivery unavailable',
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    // GAP: Mailbox's only passive mode is live-lead: it refuses interactive targets and blocking login-ended prompts.
    // No suitable inbox-only send exists for these recipients. Supply NO tell port, so no harness path is reachable;
    // keep the renewal owed on Why (login_renewed). No Activity row can claim a retry was sent or delivered.
    memory: new StateMachineMembers(kernel.state, 'warden:stray-logins'),
    record: (type, data) => kernel.log.info(type, scalars(data)),
  });
  return {
    bindings: { strayLogins },
    lifecycleOrder: 5,
    arm: (stopped: () => boolean) => {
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
