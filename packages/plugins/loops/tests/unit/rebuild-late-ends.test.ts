/**
 * The ends that seldom come: a builder that does not stop when it is asked to, one whose whole time went by before the limit stopped it, the
 * owner's stop in the middle of a wake, and a launch that Ferrets says is over. Never two builders in one folder, and never a silent wait.
 */
import { describe, expect, it } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { loopFerrets } from '../../daemon/lib/rebuild/ferrets.ts';
import type { SeatStop } from '../../daemon/lib/rebuild/ports.ts';
import { rebuildRig, type RebuildRig } from '../support/rebuild-rig.ts';

const MINUTE = 60_000;
const LIMIT: Omit<SeatStop, 'atMs'> = { by: 'limit', why: 'its login ran out of what it may spend' };

const stopBuilder = (r: RebuildRig, stop: Omit<SeatStop, 'atMs'>) => {
  const builder = r.fakes.live('builder')[0];
  if (builder === undefined) throw new Error('nobody builds');
  r.fakes.endedBy.set(builder.ferret, { ...stop, atMs: r.fakes.now });
  builder.state = 'ended';
  return builder;
};
const builders = (r: RebuildRig) => r.fakes.seated.filter(each => each.slot === 'builder');

describe('a builder of an earlier round that lives again and does not stop', () => {
  it('should be named in a warning, the newer one left at work, and the lead not told that it was stopped', async () => {
    const r = await rebuildRig();
    await r.tick();
    const old = stopBuilder(r, { by: 'other', why: 'the owner stopped it' });
    for (let look = 0; look < 6 && (await r.round())?.n === 1; look += 1) {
      await r.tick();
      r.fakes.advance(15_000);
    }
    const newer = r.fakes.live('builder')[0];
    expect(newer?.ferret).not.toBe(old.ferret);
    old.state = 'live';
    r.fakes.stubborn.add(old.ferret);

    await r.tick();

    expect(
      r.fakes.warnings.filter(each => each.includes('a builder of an earlier round cannot be stopped')),
    ).not.toEqual([]);
    expect(newer?.state).toBe('live');
    expect((await r.told()).some(text => text.includes('was started again while a newer one works'))).toBe(false);
  });
});

describe('a builder the login limit stopped', () => {
  it('should leave the round unfinished, and not be woken, when its whole time had gone by', async () => {
    const r = await rebuildRig();
    await r.tick();
    r.fakes.advance((r.fakes.settings.minutes.builder + 1) * MINUTE);
    const builder = stopBuilder(r, LIMIT);

    await r.tick();

    expect((await r.rounds.round('F12', 1))?.missed).toBe(true);
    expect((await r.told()).some(text => text.includes('minutes in all and was not finished'))).toBe(true);
    expect(builder.told).toHaveLength(1);
  });

  it('should be told as trouble, with nobody started beside it, when its wake failed and it cannot be stopped', async () => {
    const r = await rebuildRig();
    await r.tick();
    stopBuilder(r, LIMIT);
    r.fakes.loopFerrets.wake = async ferret => {
      r.fakes.stubborn.add(ferret);
      r.fakes.of(ferret).state = 'live';
      return err('its new turn could not be typed into its pane');
    };

    await r.tick();

    expect((await r.told()).some(text => text.includes('trouble with the wake of the builder'))).toBe(true);
    expect(builders(r)).toHaveLength(1);
  });

  it('should not go on when the owner stopped the loop while it was woken', async () => {
    const r = await rebuildRig();
    await r.tick();
    const builder = stopBuilder(r, LIMIT);
    r.fakes.loopFerrets.wake = async ferret => {
      await r.stop('the owner said stop');
      r.fakes.of(ferret).state = 'live';
      return ok(undefined);
    };

    await r.tick();

    expect((await r.run())?.state).toBe('stopped');
    expect(r.fakes.stopped).toContain(builder.ferret);
    expect(r.fakes.live('builder')).toEqual([]);
  });
});

describe('what Ferrets holds for a request id', () => {
  type Reservation = () => Promise<unknown>;
  const asking = (reservationOf: Reservation) =>
    loopFerrets(
      { reservationOf, start: async () => err({ code: 'failed', reason: 'the program showed no box' }) } as never,
      { standing: async () => 'ended', leadStanding: async () => 'live' } as never,
      async () => [],
    );
  const REQUEST = { requestId: 'x', lead: 'l', folder: '/f', runtime: 'r', title: 't', prompt: 'p' };
  const unreadable: Reservation = async () => {
    throw new Error('the record cannot be read');
  };

  it.each<[string, Reservation, 'over' | 'error']>([
    ['it says the launch is over', async () => ({ state: 'failed' }), 'over'],
    ['it still holds the launch', async () => ({ state: 'started' }), 'error'],
    ['it cannot be read', unreadable, 'error'],
  ])('should make a failed launch final only when %s', async (_name, reservationOf, kind) => {
    expect(await asking(reservationOf).start(REQUEST)).toEqual(err({ why: 'the program showed no box', kind }));
  });

  it.each<['none' | 'held' | 'unreadable', Reservation]>([
    ['none', async () => undefined],
    ['held', async () => ({ state: 'started' })],
    ['unreadable', unreadable],
  ])('should be said as %s', async (said, reservationOf) => {
    expect(await asking(reservationOf).reserved('x')).toBe(said);
  });
});
