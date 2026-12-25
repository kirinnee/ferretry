import { milliseconds } from '@ferretry/std';
import { StateListedNotices } from '../adapters/index.ts';
import { type LoadWait, LoadWaitTracker } from '../lib/load-wait.ts';
import { MachinePressureNotice } from '../lib/machine-pressure-notice.ts';
import { SettingsUnreadNotice } from '../lib/settings-unread-notice.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the pressure is looked at: often enough that a spike is told from pressure that lasts, cheap because it reads the guard's cached sample. */
const WARDEN_PRESSURE_TICK_SECONDS = 30;

function register({
  kernel,
  machineReadingNotice,
  machineNotices,
  configStore,
  currentConfig,
  nowMs,
}: Pick<
  WardenContext,
  'kernel' | 'machineReadingNotice' | 'machineNotices' | 'configStore' | 'currentConfig' | 'nowMs'
>) {
  // The busy-computer wait the Warden page says (`load-wait.ts`): looked at with every pressure look and when the status is read.
  const loadWait = new LoadWaitTracker();
  const syncLoad = (): void => loadWait.sync(kernel.loop?.machineHold?.(), kernel.loop?.machineStrain?.(), nowMs());
  const syncMachineReading = () => machineReadingNotice.sync(kernel.loop?.machineHold?.()).catch(() => undefined);

  // Disk or memory pressure that LASTS: one quiet owner item per episode (`machine-pressure-notice.ts`).
  let stopped = false;
  const pressureNotice = new MachinePressureNotice({
    notices: machineNotices,
    index: new StateListedNotices(kernel.state),
    armed: async () => !stopped && (await currentConfig()).enabled,
    nowMs,
  });

  // A settings file that cannot be read (the Warden then runs with everything off): one quiet owner item while that lasts.
  const settingsNotice = new SettingsUnreadNotice(machineNotices);

  return {
    bindings: {
      syncMachineReading,
      /** The busy-computer wait as of now (a fresh look first, so a status read between two looks is not stale). */
      loadWait: (): LoadWait | undefined => {
        syncLoad();
        return loadWait.read();
      },
    },
    lifecycleOrder: 4,
    arm: (isStopped: () => boolean) => {
      let looking = false;
      const look = async (): Promise<void> => {
        if (looking || isStopped()) return;
        looking = true;
        try {
          syncLoad();
          await pressureNotice.sync(kernel.loop?.machineHold?.(), kernel.loop?.machineStrain?.());
          await settingsNotice.sync(configStore.unread() !== undefined);
        } catch (error) {
          kernel.log.warn('warden: the machine pressure notice could not be updated', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      return {
        stopTick: kernel.clock.every(milliseconds(WARDEN_PRESSURE_TICK_SECONDS * 1000), () => void look()),
        stop: () => {
          stopped = true;
        },
      };
    },
  };
}

export default {
  id: 'machine-hold',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
