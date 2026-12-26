/**
 * A builder that is woken for a further turn (the checks were red) is still ONE ferret in ONE folder. Ferrets leaves a ferret alive when
 * the words of its new turn cannot be typed; the owner's stop or a halt of all loops can come while the wake is on its way.
 */
import { describe, expect, it } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { act, rebuildRig, sha } from '../support/rebuild-rig.ts';

const red = (fakes: { red: (commit: string) => boolean }): void => {
  fakes.red = commit => commit === sha(1, 1);
};
/** The builder has made its first commit, the checks are red, and the next look wakes it. */
const readyToWake = async () => {
  const r = await rebuildRig(fakes => red(fakes));
  await r.tick();
  await act(r, {});
  return r;
};

describe('a wake that fails', () => {
  it('should stop the old builder before a fresh one starts', async () => {
    const r = await readyToWake();
    const old = r.fakes.live('builder')[0]?.ferret ?? r.fakes.seated[0]?.ferret ?? '';
    r.fakes.loopFerrets.wake = async ferret => {
      r.fakes.of(ferret).state = 'live';
      return err('its new turn could not be typed into its pane');
    };

    await r.tick();

    expect(r.fakes.stopped).toContain(old);
    expect(r.fakes.live('builder')).toHaveLength(1);
    expect(r.fakes.live('builder')[0]?.ferret).not.toBe(old);
  });

  it('should start nobody beside a builder that cannot be stopped, and say so', async () => {
    const r = await readyToWake();
    r.fakes.loopFerrets.wake = async ferret => {
      // Only now does it not stop: the end of its first turn went through.
      r.fakes.stubborn.add(ferret);
      r.fakes.of(ferret).state = 'live';
      return err('its new turn could not be typed into its pane');
    };

    for (let look = 0; look < 4; look += 1) {
      await r.tick();
      r.fakes.advance(60_000);
    }

    expect(r.fakes.seated.filter(each => each.slot === 'builder')).toHaveLength(1);
    expect((await r.told()).some(line => line.includes('trouble with the start of the builder'))).toBe(true);
  });
});

describe('the owner’s stop while a builder is woken', () => {
  it('should leave no builder running', async () => {
    const r = await readyToWake();
    r.fakes.loopFerrets.wake = async (ferret, words) => {
      await r.stop('the owner said stop');
      r.fakes.advance(1000);
      const seen = r.fakes.of(ferret);
      seen.state = 'live';
      seen.told.push(words);
      return ok(undefined);
    };

    await r.tick();

    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.live('builder')).toHaveLength(0);
  });
});

describe('a fresh start that was asked for the row', () => {
  const woken = (r: Awaited<ReturnType<typeof readyToWake>>, failFirst: boolean) => {
    const calls = { wakes: 0 };
    r.fakes.loopFerrets.wake = async ferret => {
      calls.wakes += 1;
      r.fakes.of(ferret).state = 'live';
      return failFirst && calls.wakes === 1 ? err('its new turn could not be typed into its pane') : ok(undefined);
    };
    return calls;
  };

  it('should never be followed by a wake of the old builder, when its answer did not come home', async () => {
    const r = await readyToWake();
    const old = r.fakes.seated[0];
    const calls = woken(r, true);
    const plain = r.fakes.loopFerrets.start;
    let lost = false;
    r.fakes.loopFerrets.start = async request => {
      if (lost) return await plain(request);
      lost = true;
      await plain(request);
      throw new Error('the daemon died before the answer');
    };

    await r.tick().catch(() => undefined);
    r.restart();
    r.fakes.advance(15_000);
    await r.tick();

    expect(calls.wakes).toBe(1);
    expect(old?.state).toBe('ended');
    expect(r.fakes.live('builder')).toHaveLength(1);
    expect(r.fakes.seated.filter(each => each.slot === 'builder')).toHaveLength(2);
  });

  it('should leave the old builder asleep when the fresh one was started and stopped again before the next look', async () => {
    const r = await readyToWake();
    const calls = woken(r, true);

    await r.tick();
    for (const seat of r.fakes.live('builder')) seat.state = 'ended';
    r.fakes.advance(15_000);
    await r.tick();

    expect(calls.wakes).toBe(1);
    expect(r.fakes.live('builder').map(each => each.ferret)).not.toContain(r.fakes.seated[0]?.ferret);
  });

  it('should start and wake nobody in a look when Ferrets cannot say what it holds', async () => {
    const r = await readyToWake();
    const calls = woken(r, false);
    r.fakes.reservedError = true;
    const before = r.fakes.asked.length;

    await r.tick();

    expect(calls.wakes).toBe(0);
    expect(r.fakes.asked).toHaveLength(before);
    r.fakes.reservedError = false;
    r.fakes.advance(15_000);
    await r.tick();
    expect(calls.wakes).toBe(1);
  });
});

describe('an old builder that still lives when it is to be woken', () => {
  /** Its end is seen once, as it was; the look right before the wake finds it running (a stop that failed, or a wake whose answer was lost). */
  const livingAtWake = async (cannotStop: boolean) => {
    const r = await readyToWake();
    const old = r.fakes.seated[0];
    if (old === undefined) throw new Error('nobody builds');
    const order: string[] = [];
    const look = r.fakes.loopFerrets.look;
    const stopAll = r.fakes.loopFerrets.stopAll;
    let looks = 0;
    let stopped = false;
    r.fakes.loopFerrets.look = async ferret => {
      if (ferret === old.ferret) {
        looks += 1;
        if (looks >= 2 && !stopped) return { standing: 'live' };
      }
      return await look(ferret);
    };
    r.fakes.loopFerrets.stopAll = async (ferret, why) => {
      if (why.includes('woken')) order.push('stop');
      if (cannotStop && why.includes('woken')) return 1;
      stopped = stopped || why.includes('woken');
      return await stopAll(ferret, why);
    };
    r.fakes.loopFerrets.wake = async ferret => {
      order.push('wake');
      r.fakes.of(ferret).state = 'live';
      return ok(undefined);
    };
    return { r, order };
  };

  it('should be stopped first, and woken only when nobody is left', async () => {
    const { r, order } = await livingAtWake(false);

    await r.tick();

    expect(order).toEqual(['stop', 'wake']);
  });

  it('should be no wake and a trouble when it cannot be stopped', async () => {
    const { r, order } = await livingAtWake(true);

    await r.tick();

    expect(order).toEqual(['stop']);
    expect((await r.told()).some(line => line.includes('trouble with the start of the builder'))).toBe(true);
  });
});

describe('a halt of all loops', () => {
  it('should wake nobody', async () => {
    const r = await readyToWake();
    let wakes = 0;
    const plain = r.fakes.loopFerrets.wake;
    r.fakes.loopFerrets.wake = async (ferret, words) => {
      wakes += 1;
      return await plain(ferret, words);
    };
    r.fakes.gateRefusal = 'all loops are halted';

    await r.tick();

    expect(wakes).toBe(0);
    expect(r.fakes.live('builder')).toHaveLength(0);
  });
});
