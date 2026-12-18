import { describe, it } from 'bun:test';
import should from 'should';
import { ProfileLoginLock } from '../../../daemon/lib/profile-login-lock.ts';

/** A clock the test turns by hand: `after` is the only timer the lock owns. */
function lockWorld(profiles: Readonly<Record<string, string | undefined>>) {
  const drops: string[] = [];
  const timers = new Map<number, { readonly at: number; readonly fire: () => void }>();
  let now = 0;
  let next = 0;
  const lock = new ProfileLoginLock({
    profileOf: async (ferret, page) => profiles[`${ferret}/${page}`],
    after: (ms, fire) => {
      const id = next++;
      timers.set(id, { at: now + ms, fire });
      return () => void timers.delete(id);
    },
    waitMs: 1000,
    holdMs: 5000,
    dropped: profile => void drops.push(profile),
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.fire();
  };
  return { lock, advance, drops, pending: () => timers.size };
}

const settled = async (promise: Promise<unknown>): Promise<boolean> =>
  await Promise.race([promise.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 10))]);

describe('one login at a time per browser profile', () => {
  const profiles = { 'a/p': 'work', 'b/p': 'work', 'c/p': 'work', 'd/p': 'home', 'e/p': undefined, 'f/p': undefined };

  it('should make a second sign-in on the same profile wait for the first, then run it', async () => {
    const { lock } = lockWorld(profiles);
    const first = await lock.begin({ ferret: 'a', page: 'p' });
    const second = lock.begin({ ferret: 'b', page: 'p' });

    should(await settled(second)).equal(false);
    (first as { release(): void }).release();
    should(await second).have.property('release');
  });

  it('should hand the turn on in order, one at a time, when three queue on one profile', async () => {
    const { lock } = lockWorld(profiles);
    const order: string[] = [];
    const first = (await lock.begin({ ferret: 'a', page: 'p' })) as { release(): void };
    const second = lock
      .begin({ ferret: 'b', page: 'p' })
      .then(lease => (order.push('b'), lease as { release(): void }));
    const third = lock.begin({ ferret: 'c', page: 'p' }).then(lease => (order.push('c'), lease as { release(): void }));
    await settled(second);
    first.release();
    (await second).release();
    await third;

    should(order).eql(['b', 'c']);
  });

  it('should not make a sign-in on another profile, or one with no profile, wait', async () => {
    const { lock } = lockWorld(profiles);
    await lock.begin({ ferret: 'a', page: 'p' });

    should(await settled(lock.begin({ ferret: 'd', page: 'p' }))).equal(true);
    should(await settled(lock.begin({ ferret: 'e', page: 'p' }))).equal(true);
    should(await settled(lock.begin({ ferret: 'e', page: 'p' }))).equal(true);
    should(await settled(lock.begin({ ferret: 'f', page: 'p' }))).equal(true);
  });

  it('should refuse, naming why, a sign-in that waited longer than the bound, and leave the queue intact', async () => {
    const { lock, advance } = lockWorld(profiles);
    const first = (await lock.begin({ ferret: 'a', page: 'p' })) as { release(): void };
    const second = lock.begin({ ferret: 'b', page: 'p' });
    await settled(second);
    advance(1000);

    const refused = await second;
    should(refused).have.property('refused');
    should((refused as { refused: string }).refused).containEql('only one login runs at a time per profile');
    should((refused as { refused: string }).refused).containEql('This sign-in waited 1 seconds behind another');
    first.release();
    should(await settled(lock.begin({ ferret: 'c', page: 'p' }))).equal(true);
  });

  it('should free a profile whose holder never lets go, after the hold bound', async () => {
    const { lock, advance, drops } = lockWorld(profiles);
    await lock.begin({ ferret: 'a', page: 'p' });
    const second = lock.begin({ ferret: 'b', page: 'p' });
    await settled(second);
    advance(5000);
    should(drops).eql(['work']);

    // The stuck holder is dropped and the queue moves on: the waiter now holds the turn, so a third waits behind it.
    const lease = (await second) as { release(): void };
    should(lease).have.property('release');
    const third = lock.begin({ ferret: 'c', page: 'p' });
    should(await settled(third)).equal(false);
    lease.release();
    should(await third).have.property('release');
  });

  it('should say a turn is live only until it is released or dropped at its hold bound', async () => {
    const { lock, advance } = lockWorld(profiles);
    const first = (await lock.begin({ ferret: 'a', page: 'p' })) as { release(): void; live(): boolean };
    should(first.live()).equal(true);
    advance(5000);
    should(first.live()).equal(false);

    const second = (await lock.begin({ ferret: 'a', page: 'p' })) as { release(): void; live(): boolean };
    should(second.live()).equal(true);
    second.release();
    should(second.live()).equal(false);
  });

  it('should ignore a second release and leave no timer behind', async () => {
    const { lock, pending } = lockWorld(profiles);
    const lease = (await lock.begin({ ferret: 'a', page: 'p' })) as { release(): void };
    lease.release();
    lease.release();

    should(pending()).equal(0);
    should(await settled(lock.begin({ ferret: 'b', page: 'p' }))).equal(true);
  });

  it('should treat a profile answer that throws as no profile, never as a wait', async () => {
    const lock = new ProfileLoginLock({
      profileOf: async () => {
        throw new Error('browsers is down');
      },
      after: () => () => undefined,
      waitMs: 1,
      holdMs: 1,
    });

    should(await lock.begin({ ferret: 'a', page: 'p' })).have.property('release');
  });
});
