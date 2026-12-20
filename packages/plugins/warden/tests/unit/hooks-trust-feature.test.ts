import { describe, it } from 'bun:test';
import should from 'should';
import feature from '../../daemon/features/200-hooks-trust.feature.ts';
import type { WardenContext } from '../../daemon/features/shared.ts';
import { wardenState } from '../support/kernel.ts';
import { session } from './sweep-harness.ts';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 80; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

interface Screen {
  readonly mode: 'auto' | 'interactive';
  readonly login: string | undefined;
}

function world(screens: Record<string, Screen>, options: { enabled?: boolean } = {}) {
  let enabled = options.enabled ?? true;
  const trace: string[] = [];
  const fail = { raise: false };
  let tick: (() => void) | undefined;
  let stops = 0;
  const context = {
    kernel: {
      clock: {
        every: (_interval: number, callback: () => void) => {
          tick = callback;
          return () => {
            stops += 1;
          };
        },
      },
      log: { info: () => undefined, warn: (message: string) => void trace.push(message) },
      state: wardenState(),
    },
    ferrets: {
      prompt: async (id: string) => ({ dialog: { id: `${id}-d`, kind: 'hooks-review', harness: 'codex' } }),
      get: async (id: string) => ({ login: screens[id]?.login }),
    },
    machineNotices: {
      raiseOrUpdate: async (ref: string) => {
        if (fail.raise) throw new Error('the agenda refused');
        trace.push(`raise ${ref}`);
      },
      resolve: async (ref: string) => void trace.push(`close ${ref}`),
    },
    fleetNow: async () => Object.entries(screens).map(([id, each]) => session({ id, mode: each.mode })),
    currentConfig: async () => ({ enabled }),
    late: {
      dialogClear: {
        clear: async (dialogs: readonly { sessionId: string }[]) => {
          for (const each of dialogs) trace.push(`decline ${each.sessionId}`);
          return { toTell: [] };
        },
      },
    },
  } as unknown as WardenContext;
  const contribution = feature.register(context);
  const down = { value: false };
  const armed = contribution.arm!(() => down.value);
  return {
    trace,
    fail,
    screens,
    stops: () => stops,
    disarm: () => {
      down.value = true;
    },
    armed,
    set: (value: boolean) => {
      enabled = value;
    },
    look: async (): Promise<void> => {
      tick!();
      await flush();
    },
  };
}

describe('the hooks trust look', () => {
  it('should raise the ask FIRST and decline an autonomous ferret’s screen only after it stands', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    await w.look();
    should(w.trace).eql(['raise warden:hooks-trust:work', 'decline auto1']);
  });

  it('should decline nothing when the ask could not be raised, and try again at the next look', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    w.fail.raise = true;
    await w.look();
    should(w.trace).eql([]);
    w.fail.raise = false;
    await w.look();
    should(w.trace).eql(['raise warden:hooks-trust:work', 'decline auto1']);
  });

  it('should ask for a ferret a person drives and never press its screen', async () => {
    const w = world({ mine: { mode: 'interactive', login: 'work' } });
    await w.look();
    should(w.trace).eql(['raise warden:hooks-trust:work']);
  });

  it('should be quiet while Warden is off, and close what stood when it is switched off', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } }, { enabled: false });
    await w.look();
    should(w.trace).eql([]);
    w.set(true);
    await w.look();
    w.set(false);
    await w.look();
    should(w.trace).eql(['raise warden:hooks-trust:work', 'decline auto1', 'close warden:hooks-trust:work']);
  });

  it('should close the ask once no ferret of the login shows the screen', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    await w.look();
    delete w.screens.auto1;
    await w.look();
    should(w.trace.at(-1)).equal('close warden:hooks-trust:work');
  });

  it('should ask nothing for a ferret whose login is unknown', async () => {
    const w = world({ auto1: { mode: 'auto', login: undefined } });
    await w.look();
    should(w.trace).eql([]);
  });

  it('should look one at a time, and cancel its timer when disarmed', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    const tick = w.look();
    await w.look();
    await tick;
    should(w.trace.filter(line => line.startsWith('raise'))).have.length(1);
    w.armed.stopTick?.();
    should(w.stops()).equal(1);
  });

  it('should write and press nothing once disarmed, even for a look already under way', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    w.disarm();
    await w.look();
    should(w.trace).eql([]);
  });

  it('should say so, and go on, when a look fails', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    (w.screens as Record<string, unknown>).broken = undefined;
    await w.look();
    should(w.trace.some(line => line.startsWith('warden: a hooks trust look failed'))).be.true();
  });
});
