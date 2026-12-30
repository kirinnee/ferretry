/**
 * A FERRET AT ITS LIMIT GOES TO A LOGIN NOBODY HAS USED FOR HOURS, the whole way: the REAL daemon, the REAL `fy`, a REAL terminal and two
 * logins of the stand-in `claude` (`two-logins-world.ts`). The short token of the second login has ended: the maker refuses it, so no number
 * of it can be read, and the tool renews it by itself when a ferret starts there.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { TwoLoginsWorld } from '../support/two-logins-world.ts';

setDefaultTimeout(240_000);

const RESETS_AT = Math.ceil(Date.now() / 3_600_000) * 3600 + 3 * 3600;
/** The Warden takes a number for a fresh one for this long at the least; here it is the setting. */
const FRESH_MS = 10_000;

describe('a ferret at its limit beside a login that has rested (SIT)', () => {
  let world: TwoLoginsWorld;
  /** The logins that are full: whoever is asked there meets the limit. */
  const full = new Set<string>();

  beforeAll(async () => {
    world = await TwoLoginsWorld.start('claude-code', { rested: 'second' });
    await world.ok('PATCH', '/v1/warden/config', { staleAfterMs: FRESH_MS });
    world.model.script = ({ login }) =>
      login !== undefined && full.has(login) ? { act: 'limit', resetsAt: RESETS_AT } : undefined;
  });
  afterAll(async () => {
    await world?.stop();
  });

  const cut = async (on: 'first' | 'second'): Promise<string> => {
    const id = await world.ferret(on, 'begin');
    await world.state(id, 'idle');
    full.add(on);
    await world.uses(on, 100);
    await world.send(id, 'Go on, please.');
    await world.met('it met its limit', () =>
      world.model.asked.some(asked => asked.ferret === id && asked.latest.includes('Go on, please.')),
    );
    return id;
  };
  const goesTo = async (id: string, to: 'first' | 'second'): Promise<void> => {
    await world.met(`it is on the ${to} login`, async () => {
      await world.look();
      return (await world.loginOf(id)) === to;
    });
    await world.met('it was asked there', () =>
      world.model.asked.some(asked => asked.ferret === id && asked.login === to),
    );
  };
  const asks = async (id: string) =>
    (await world.wardenSaid(id)).filter(said => said.detail.includes('waits for your approval'));

  it('moves it there by itself though no number was ever read, and then knows the true number', async () => {
    expect(await world.known('second')).toBeUndefined();
    const id = await cut('first');
    await goesTo(id, 'second');
    expect(world.makerRefused).toContain('second');
    await world.met('its true number is known', async () => (await world.known('second')) === 10);
    expect(await asks(id)).toEqual([]);
  });

  it('goes by the last number, and the first answer there brings the true one, also when it is far from it', async () => {
    // The last number of the first login says 10; another computer has used the rest since. Now the second one is full.
    await world.uses('first', 10);
    await world.ok('POST', '/v1/logins/first/check', {});
    await world.met('its last number is 10', async () => (await world.known('first')) === 10);
    await world.rests('first');
    await Bun.sleep(FRESH_MS + 1_000);
    await world.uses('first', 100);
    const id = await cut('second');
    await goesTo(id, 'first');
    await world.met('the true number is known', async () => (await world.known('first')) === 100);
    expect(await asks(id)).toEqual([]);
  });
});
