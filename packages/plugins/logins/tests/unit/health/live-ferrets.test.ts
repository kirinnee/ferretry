/** The roster question the idle Codex renewal asks: any doubt answers "maybe" (undefined), and a maybe never renews. */
import { describe, it } from 'bun:test';
import should from 'should';
import { liveFerretsOn } from '../../../daemon/lib/health/live-ferrets.ts';

const ferret = (over: Record<string, unknown>) => ({ id: 'f', login: 'cx', state: 'working', ...over });
const api = (roster: readonly unknown[], complete: boolean | undefined) => ({
  list: async () => roster as never,
  ...(complete === undefined ? {} : { rosterComplete: async () => complete }),
});

describe('liveFerretsOn', () => {
  it('an incomplete roster (or a provider that cannot say) is a maybe, never a zero', async () => {
    should(await liveFerretsOn(api([], false), 'cx')).be.undefined();
    should(await liveFerretsOn(api([], undefined), 'cx')).be.undefined();
  });

  it('counts the not-stopped ferrets of THIS login only', async () => {
    const roster = [ferret({ id: 'a' }), ferret({ id: 'b', state: 'idle' }), ferret({ id: 'c', login: 'other' })];
    should(await liveFerretsOn(api(roster, true), 'cx')).equal(2);
  });

  it('a stopped ferret with a recorded end is not busy; one with NO recorded end is (a stop nobody confirmed)', async () => {
    const ended = ferret({ state: 'stopped', cause: { kind: 'stopped' } });
    should(await liveFerretsOn(api([ended], true), 'cx')).equal(0);
    const unconfirmed = ferret({ id: 'u', state: 'stopped' });
    should(await liveFerretsOn(api([ended, unconfirmed], true), 'cx')).equal(1);
  });

  it('an empty complete roster is a real zero', async () => {
    should(await liveFerretsOn(api([], true), 'cx')).equal(0);
  });
});

describe('renew-now reporter safety', () => {
  it('never excludes a starting reporter from the live count', async () => {
    should(await liveFerretsOn(api([ferret({ id: 'reporter', state: 'starting' })], true), 'cx', 'reporter')).equal(1);
  });
  it('excludes the working reporter but keeps other working ferrets', async () => {
    should(
      await liveFerretsOn(api([ferret({ id: 'reporter' }), ferret({ id: 'other' })], true), 'cx', 'reporter'),
    ).equal(1);
    should(await liveFerretsOn(api([ferret({ id: 'reporter' })], true), 'cx', 'reporter')).equal(0);
  });
});
