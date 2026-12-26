/**
 * Only the ferret's own done (`completed`) is an end of work. A builder the login limit stopped goes on in the same turn and the same
 * folder; one that anything else stopped leaves the round unfinished with the true reason and is never woken by the loop.
 */
import { describe, expect, it } from 'bun:test';
import type { SeatStop } from '../../daemon/lib/rebuild/ports.ts';
import { forLead, LEAD_MESSAGE_MAX } from '../../daemon/lib/rounds/lead-words.ts';
import { err, ok } from '@ferretry/std';
import { act, playOut, rebuildRig, type RebuildRig } from '../support/rebuild-rig.ts';

const MINUTE = 60_000;
const LIMIT: Omit<SeatStop, 'atMs'> = { by: 'limit', why: 'its login ran out of what it may spend' };

/** The builder ends half way, from outside. */
const stopBuilder = (r: RebuildRig, stop: Omit<SeatStop, 'atMs'>) => {
  const builder = r.fakes.live('builder')[0];
  if (builder === undefined) throw new Error('nobody builds');
  r.fakes.endedBy.set(builder.ferret, { ...stop, atMs: r.fakes.now });
  builder.state = 'ended';
  return builder;
};

describe('a builder the login limit stopped', () => {
  it('should be woken, the same one in the same folder, when its login may start; nothing is committed or reviewed before', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = stopBuilder(r, LIMIT);
    r.fakes.wakeRefused = 'the login has nothing left';

    await r.tick();

    expect(r.fakes.seated).toHaveLength(1);
    expect(builder.state).toBe('ended');
    expect((await r.told()).some(line => line.includes('waits: its login has to start again first'))).toBe(true);
    r.fakes.wakeRefused = undefined;
    r.fakes.advance(15_000);
    await r.tick();

    expect(builder.state).toBe('live');
    expect(r.fakes.seated).toHaveLength(1);
    expect((await r.round())?.n).toBe(1);
    await playOut(r, {});
    expect((await r.run())?.state).toBe('passed');
    expect(r.fakes.seated.filter(each => each.slot === 'builder')).toHaveLength(1);
  });

  it('should not be woken under a halt of all loops', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = stopBuilder(r, LIMIT);
    r.fakes.gateRefusal = 'all loops are halted';

    await r.tick();

    expect(builder.told).toHaveLength(1);
    expect(builder.state).toBe('ended');
  });

  it('should count the ends after a refused wake like any other: three in a row that changed nothing', async () => {
    const r = await rebuildRig();
    await r.tick();
    stopBuilder(r, LIMIT);
    r.fakes.wakeRefused = 'its login is paused';
    await r.tick();
    r.fakes.wakeRefused = undefined;
    r.fakes.advance(MINUTE);
    await r.tick();
    for (let cycle = 0; cycle < 3; cycle += 1) {
      stopBuilder(r, LIMIT);
      r.fakes.advance(MINUTE);
      await r.tick();
    }

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect((await r.told()).some(line => line.includes('3 times in a row'))).toBe(true);
  });

  it('should leave the round unfinished after three wakes in a row that changed nothing', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = r.fakes.live('builder')[0];
    for (let cycle = 0; cycle < 4; cycle += 1) {
      stopBuilder(r, LIMIT);
      await r.tick();
      r.fakes.advance(MINUTE);
    }

    expect(builder?.told).toHaveLength(4);
    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect((await r.told()).some(line => line.includes('3 times in a row'))).toBe(true);
  });

  it('should be woken again and again while each time it changed something', async () => {
    const r = await rebuildRig();
    await r.tick();
    for (let cycle = 0; cycle < 5; cycle += 1) {
      r.fakes.folderNow = `tree-${String(cycle)}`;
      stopBuilder(r, LIMIT);
      await r.tick();
      r.fakes.advance(MINUTE);
    }

    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
    expect(r.fakes.live('builder')).toHaveLength(1);
  });

  it('should count only the time it ran, over all its wakes, against its minutes', async () => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.advance(60 * MINUTE);
    stopBuilder(r, LIMIT);
    r.fakes.advance(5 * 60 * MINUTE);
    await r.tick();
    expect(r.fakes.live('builder')).toHaveLength(1);
    r.fakes.advance(20 * MINUTE);
    await r.tick();
    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);

    r.fakes.advance(15 * MINUTE);
    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect((await r.told()).some(line => line.includes('was not finished after'))).toBe(true);
  });
});

describe('a wake after the limit that leaves the builder alive', () => {
  it('should stop it and try again, the same builder going on without a round used, and no new end counted', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = r.fakes.live('builder')[0];
    if (builder === undefined) throw new Error('nobody builds');
    let wakes = 0;
    r.fakes.loopFerrets.wake = async ferret => {
      wakes += 1;
      const seen = r.fakes.of(ferret);
      seen.state = 'live';
      if (wakes <= 5) {
        // Ferrets left it alive and typed nothing; the loop stops it, and Ferrets records a newer end.
        r.fakes.advance(1000);
        r.fakes.endedBy.set(ferret, { ...LIMIT, atMs: r.fakes.now + 1 });
        return err('its new turn could not be typed into its pane');
      }
      r.fakes.endedBy.delete(ferret);
      seen.told.push('words');
      return ok(undefined);
    };
    stopBuilder(r, LIMIT);

    for (let look = 0; look < 6; look += 1) {
      await r.tick();
      r.fakes.advance(15_000);
    }

    expect(wakes).toBe(6);
    expect(builder.state).toBe('live');
    expect(r.fakes.live('builder')).toHaveLength(1);
    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
    expect(r.fakes.stopped).toContain(builder.ferret);
  });
});

describe('a builder somebody else brought back', () => {
  it('should have its clock begin when it was brought back, not at its first start', async () => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.advance(60 * MINUTE);
    const builder = stopBuilder(r, LIMIT);
    r.fakes.advance(3 * 60 * MINUTE);
    // The owner raised the limit and pressed resume before the loop looked.
    builder.state = 'live';
    r.fakes.endedBy.delete(builder.ferret);
    r.fakes.lastStarts.set(builder.ferret, r.fakes.now);
    r.fakes.advance(30 * MINUTE);

    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
    expect(builder.state).toBe('live');
  });

  it('should be stopped with whole minutes in the reason when its own are over', async () => {
    const r = await rebuildRig();
    await r.tick();
    const reasons: string[] = [];
    const stopAll = r.fakes.loopFerrets.stopAll;
    r.fakes.loopFerrets.stopAll = async (ferret, why) => {
      reasons.push(why);
      return await stopAll(ferret, why);
    };
    r.fakes.advance(60 * MINUTE + 16_000);
    stopBuilder(r, LIMIT);
    await r.tick();
    r.fakes.advance(31 * MINUTE);

    await r.tick();

    expect(reasons.filter(why => why.includes('minutes are over'))).toEqual(['its 30 minutes are over']);
  });
});

describe('a limit that waits', () => {
  it('should read the folder once for the stop, not at every look', async () => {
    const r = await rebuildRig();
    await r.tick();
    stopBuilder(r, LIMIT);
    r.fakes.wakeRefused = 'the login has nothing left';

    for (let look = 0; look < 20; look += 1) {
      await r.tick();
      r.fakes.advance(15_000);
    }

    expect(r.fakes.folderReads).toBe(1);
  });
});

describe('a reviewer that ended', () => {
  it('should be judged by its answer, not by how it ended: it is replaced as before', async () => {
    const r = await rebuildRig();
    await r.tick();
    await act(r, {});
    await r.tick();
    const reviewer = r.fakes.live('review:')[0];
    if (reviewer === undefined) throw new Error('nobody reviews');
    r.fakes.endedBy.set(reviewer.ferret, { by: 'other', why: 'the owner stopped it', atMs: r.fakes.now });
    reviewer.state = 'ended';

    await r.tick();

    expect(r.fakes.seated.filter(each => each.slot.startsWith('review:'))).toHaveLength(2);
    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
  });
});

describe('a builder anything else stopped', () => {
  it.each([
    ['the owner', 'the owner stopped it'],
    ['the Warden', 'the Warden stopped it'],
    ['a dead program', 'the agent exited with code 1'],
  ])('should leave the round unfinished with the true reason, and never be woken (%s)', async (_who, why) => {
    const r = await rebuildRig();
    await r.tick();
    const builder = stopBuilder(r, { by: 'other', why });

    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect((await r.told()).some(line => line.includes(why) && line.includes('unreviewed'))).toBe(
      true,
    );
    expect(builder.told).toHaveLength(1);
    expect(r.fakes.seated.filter(each => each.round === 1)).toHaveLength(1);
  });

  it('should say that the loop goes on, and wake the lead with the way to end it only when the OWNER stopped it', async () => {
    const said = async (byOwner: boolean) => {
      const r = await rebuildRig();
      await r.tick();
      stopBuilder(r, { by: 'other', why: 'somebody stopped it', ...(byOwner ? { byOwner: true as const } : {}) });
      await r.tick();
      return (await r.outbox()).filter(entry => entry.kind === 'missed').map(entry => entry.message);
    };

    const [stopped, ...more] = await said(true);
    expect(more).toEqual([]);
    expect(stopped).toMatchObject({ wake: true });
    expect(stopped?.type === 'text' ? stopped.text : '').toBe(
      'Round 1 was not finished: the builder did not finish: somebody stopped it. Round 2 begins by itself with a new builder. If the owner meant the whole loop, end it: `fy round stop F12`. What the builder wrote is kept as `refs/ferretry/loops/F12/g1/try-1`, unreviewed.',
    );
    const [other] = await said(false);
    expect(other).toMatchObject({ wake: false });
    expect(other?.type === 'text' ? other.text : '').toMatch(
      / Round 2 begins by itself with a new builder\. What the builder wrote is kept as [^.]+\.$/u,
    );
  });

  it('should reach the lead whole, and with a long reason still with the whole command that ends the loop', async () => {
    const typed = async (why: string) => {
      const r = await rebuildRig();
      await r.tick();
      stopBuilder(r, { by: 'other', why, byOwner: true });
      await r.tick();
      const [told] = (await r.outbox()).filter(entry => entry.kind === 'missed').map(entry => entry.message);
      const stored = (told?.type === 'text' ? told.text : '').replaceAll('F12', 'F14179');
      return { stored: `F14179: ${stored}`, typed: forLead('F14179', stored) };
    };
    const usual = await typed('the owner stopped it');
    const long = await typed('the owner stopped it while it was working on the last part of the whole piece');

    expect(usual.typed).toBe(usual.stored);
    expect(long.typed.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    expect(long.typed).toContain('Round 2 begins by itself with a new builder.');
    expect(long.typed).toContain('end it: `fy round stop F14179`.');
  });

  it('should promise no next round when the owner stops the second builder: two unfinished rounds end the loop', async () => {
    const r = await rebuildRig();
    await r.tick();
    stopBuilder(r, { by: 'other', why: 'the owner stopped it', byOwner: true });
    for (let look = 0; look < 6 && (await r.round())?.n === 1; look += 1) {
      await r.tick();
      r.fakes.advance(15_000);
    }
    await r.tick();
    stopBuilder(r, { by: 'other', why: 'the owner stopped it', byOwner: true });
    await r.tick();
    await r.tick();

    expect((await r.run())?.state).toBe('tripped');
    const told = await r.told();
    expect(told.filter(text => text.includes('begins by itself'))).toHaveLength(1);
    expect(told.filter(text => text.endsWith('What the builder wrote is kept, unreviewed.'))).toHaveLength(1);
  });

  it('should be looked at again for ten minutes while its end cannot be read, then count as stopped by something else', async () => {
    const r = await rebuildRig();
    await r.tick();
    stopBuilder(r, { by: 'unread', why: 'its terminal ended and how it ended was not recorded' });

    await r.tick();
    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
    r.fakes.advance(11 * MINUTE);
    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
  });
});

describe('a builder the owner brings back while a newer one works', () => {
  it('should be stopped, the lead told once why, and the newer builder left alone', async () => {
    const r = await rebuildRig();
    await r.tick();
    const old = stopBuilder(r, { by: 'other', why: 'the owner stopped it' });
    for (let look = 0; look < 6 && (await r.round())?.n === 1; look += 1) {
      await r.tick();
      r.fakes.advance(15_000);
    }
    const newer = r.fakes.live('builder')[0];
    expect((await r.round())?.n).toBe(2);
    expect(newer?.ferret).not.toBe(old.ferret);

    old.state = 'live';
    await r.tick();
    await r.tick();

    expect<string>(old.state).toBe('ended');
    expect(r.fakes.stopped).toContain(old.ferret);
    expect(newer?.state).toBe('live');
    expect((await r.told()).filter(text => text.includes('was started again while a newer one works'))).toHaveLength(1);
  });
});
