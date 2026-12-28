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

function world(screens: Record<string, Screen>, options: { enabled?: boolean; unreadable?: boolean } = {}) {
  let enabled = options.enabled ?? true;
  const trace: string[] = [];
  const fail = { raise: false };
  const made: string[] = [];
  const armedFns: (() => boolean)[] = [];
  const standingSeen: string[][] = [];
  const unreadableSeen: string[][] = [];
  const unreadable = new Set<string>();
  /** Ferrets whose state Ferrets could not read, as it answers that: `{ unreadable: true }`, never `{}`. */
  const flagged = new Set<string>();
  const asked = new Set<string>();
  const clock = { now: Date.parse('2026-12-21T20:00:00.000Z') };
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
      prompt: async (id: string) => {
        if (unreadable.has(id)) throw new Error('the prompt could not be read');
        if (flagged.has(id)) return { unreadable: true };
        return { dialog: { id: `${id}-d`, kind: 'hooks-review', harness: 'codex' } };
      },
      get: async (id: string) => ({ login: screens[id]?.login }),
    },
    machineNotices: {
      // The agenda as Asks keeps it: a notice per (ref, day), made once; a login is "raised" once any day's notice exists.
      raiseOnce: async (ref: string, _request: unknown, episode: string) => {
        if (fail.raise) throw new Error('the agenda refused');
        if (asked.has(`${ref}:${episode}`)) return;
        asked.add(`${ref}:${episode}`);
        trace.push(`raise ${ref}`);
      },
      standing: async (ref: string) => {
        const open = [...asked].some(key => key.startsWith(`${ref}:`));
        return { raised: open, open };
      },
      resolve: async (ref: string) => void trace.push(`close ${ref}`),
    },
    fleetNow: async () => Object.entries(screens).map(([id, each]) => session({ id, mode: each.mode })),
    currentConfig: async () => ({ enabled }),
    // The sentence the store says while nothing of warden.yaml is in effect; none when something is.
    configStore: { unread: () => (options.unreadable === true ? 'warden.yaml cannot be read' : undefined) },
    nowMs: () => clock.now,
    late: {
      newDialogClear: (ref: string, armedNow?: () => boolean, inheritedRef?: string) => {
        made.push(inheritedRef === undefined ? ref : `${ref} (also honours ${inheritedRef})`);
        if (armedNow !== undefined) armedFns.push(armedNow);
        return {
          clear: async (
            dialogs: readonly { sessionId: string }[],
            standing?: readonly { sessionId: string }[],
            unreadableNow?: readonly string[],
          ) => {
            standingSeen.push((standing ?? []).map(each => each.sessionId));
            unreadableSeen.push([...(unreadableNow ?? [])]);
            for (const each of dialogs) trace.push(`decline ${each.sessionId}`);
            return { toTell: [] };
          },
        };
      },
    },
  } as unknown as WardenContext;
  const contribution = feature.register(context);
  const down = { value: false };
  let armedAfterDeclines: number | undefined;
  const armed = contribution.arm!(() => {
    if (
      armedAfterDeclines !== undefined &&
      trace.filter(line => line.startsWith('decline')).length >= armedAfterDeclines
    )
      return true;
    return down.value;
  });
  return {
    trace,
    made,
    armedFns,
    standingSeen,
    unreadableSeen,
    unreadable,
    flagged,
    clock,
    fail,
    screens,
    stops: () => stops,
    disarm: () => {
      down.value = true;
    },
    armedAfter: (declines: number) => {
      armedAfterDeclines = declines;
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

  it('should be quiet while Warden is off, and never close a notice when it is switched off or the screen is gone', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } }, { enabled: false });
    await w.look();
    should(w.trace).eql([]);
    w.set(true);
    await w.look();
    w.set(false);
    await w.look();
    delete w.screens.auto1;
    w.set(true);
    await w.look();
    should(w.trace).eql(['raise warden:hooks-trust:work', 'decline auto1']);
  });

  it('should be as quiet as when it is off, and press no key, while nothing of warden.yaml is in effect', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } }, { unreadable: true });

    await w.look();
    await w.look();

    should(w.trace).eql([]);
  });

  it('should not raise again on a later day while the notice still stands', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    await w.look();
    await w.look();
    w.clock.now += 24 * 3_600_000;
    await w.look();
    should(w.trace.filter(line => line.startsWith('raise'))).have.length(1);
  });

  it('should clear through a dialog clearer of its own, made once under its own memory', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' }, auto2: { mode: 'auto', login: 'work' } });
    await w.look();
    await w.look();
    should(w.made).eql(['warden:hooks-trust-clear (also honours warden:dialog-clear)']);
    should(w.trace.filter(line => line.startsWith('decline'))).eql([
      'decline auto1',
      'decline auto2',
      'decline auto1',
      'decline auto2',
    ]);
  });

  it('should press no key once disarmed, even between two screens of one look', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' }, auto2: { mode: 'auto', login: 'work' } });
    w.armedAfter(1);
    await w.look();
    should(w.trace.filter(line => line.startsWith('decline'))).eql(['decline auto1']);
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

  it('should hand the clearer every screen that still stands, so one screen’s clear never discards another’s receipt', async () => {
    const w = world({
      auto1: { mode: 'auto', login: 'work' },
      auto2: { mode: 'auto', login: 'work' },
      mine: { mode: 'interactive', login: 'work' },
    });
    await w.look();
    should(w.trace.filter(line => line.startsWith('decline'))).eql(['decline auto1', 'decline auto2']);
    should(w.standingSeen).eql([
      ['auto1', 'auto2', 'mine'],
      ['auto1', 'auto2', 'mine'],
      ['auto1', 'auto2', 'mine'],
    ]);
  });

  it('should name the ferrets whose screen could NOT be read, so a failed read forgets no receipt', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' }, auto2: { mode: 'auto', login: 'work' } });
    w.unreadable.add('auto1');
    await w.look();
    should(w.unreadableSeen.every(each => each.join() === 'auto1')).be.true();
    should(w.standingSeen.every(each => each.join() === 'auto2')).be.true();
  });

  it('should name a ferret whose state Ferrets could not read ({ unreadable: true }) as unreadable, never as showing no screen', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' }, auto2: { mode: 'auto', login: 'work' } });
    w.flagged.add('auto1');
    await w.look();
    should(w.unreadableSeen.every(each => each.join() === 'auto1')).be.true();
    should(w.standingSeen.every(each => each.join() === 'auto2')).be.true();
    should(w.trace.filter(line => line.startsWith('decline'))).eql(['decline auto2']);
  });

  it('should call the clearer on a look that read NO review screen at all, so a confirmed-empty read ends the receipts', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    await w.look();
    delete w.screens.auto1;
    const before = w.standingSeen.length;
    await w.look();
    should(w.standingSeen.length).equal(before + 1);
    should(w.standingSeen.at(-1)).eql([]);
  });

  it('should forget nothing while Warden is off, nor once it is disarmed', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } }, { enabled: false });
    await w.look();
    should(w.standingSeen).eql([]);
    w.set(true);
    w.disarm();
    await w.look();
    should(w.standingSeen).eql([]);
  });

  it('should give the clearer the feature’s own armed answer, to be asked right before every key', async () => {
    const w = world({ auto1: { mode: 'auto', login: 'work' } });
    await w.look();
    should(w.armedFns).have.length(1);
    should(w.armedFns[0]!()).be.true();
    w.disarm();
    should(w.armedFns[0]!()).be.false();
  });
});
