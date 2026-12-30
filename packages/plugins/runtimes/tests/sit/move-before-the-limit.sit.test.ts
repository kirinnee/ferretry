/**
 * A FERRET LEAVES ITS LOGIN BEFORE THE LIMIT, the whole way: the REAL daemon, the REAL `fy`, a REAL terminal, two logins of the stand-in
 * `claude` and a stand-in of its maker (`two-logins-world.ts`).
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { eventually } from '../support/over-world.ts';
import { TwoLoginsWorld } from '../support/two-logins-world.ts';

setDefaultTimeout(240_000);

describe('a ferret whose login is nearly used up (SIT)', () => {
  let world: TwoLoginsWorld;
  beforeAll(async () => {
    world = await TwoLoginsWorld.start();
  });
  afterAll(async () => {
    await world?.stop();
  });

  it('at rest: the number its own turn brought moves it to the login with room, and the maker is asked for that login once', async () => {
    world.uses('first', 96);
    const id = await world.ferret('first', 'begin');
    await world.state(id, 'idle');
    await eventually(
      'the number of the turn is known',
      async () => (await world.known('first')) === 96,
      () => world.why(),
    );
    const from = performance.now();
    console.log('MEASURE idle; the login says 96');
    if (process.env.FY_MEASURE_OWN_TIMER !== '1') await world.look();
    await eventually(
      'it is on the other login',
      async () => (await world.loginOf(id)) === 'second',
      () => world.why(),
      200_000,
    );
    console.log(
      `MEASURE moved after ${((performance.now() - from) / 1000).toFixed(1)} s; maker asked: ${world.makerAsked.join(',')}`,
    );
    await world.send(id, 'Say hello again.');
    await eventually(
      'it works there',
      () => world.model.asked.some(each => each.login === 'second'),
      () => world.why(),
    );
    expect(world.makerAsked).toEqual(['second']);
  });
});
