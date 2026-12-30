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

  const cut = async (): Promise<string> => {
    full.clear();
    await world.uses('first', 10);
    const id = await world.ferret('first', 'begin');
    await world.state(id, 'idle');
    full.add('first');
    await world.uses('first', 100);
    await world.send(id, 'Go on, please.');
    await world.met('it met its limit', () =>
      world.model.asked.some(asked => asked.ferret === id && asked.latest.includes('Go on, please.')),
    );
    return id;
  };
  const goesTo = async (id: string): Promise<void> =>
    await world.met('it is on the second login', async () => {
      await world.look();
      return (await world.loginOf(id)) === 'second';
    });
  const asks = async (id: string) =>
    (await world.wardenSaid(id)).filter(said => said.detail.includes('waits for your approval'));

  it('moves it there by itself though no number was ever read, and then knows the true number', async () => {
    expect(await world.known('second')).toBeUndefined();
    const id = await cut();
    await goesTo(id);
    expect(world.makerRefused).toContain('second');
    await world.met('it works there', () =>
      world.model.asked.some(asked => asked.ferret === id && asked.login === 'second'),
    );
    await world.met('its true number is known', async () => (await world.known('second')) === 10);
    expect(await asks(id)).toEqual([]);
  });

  it('goes by the last number, and when that login proves to be full too it stays there and does not go back', async () => {
    // The last number says 10; another computer has used the rest since.
    await world.rests('second');
    await Bun.sleep(FRESH_MS + 1_000);
    const id = await cut();
    full.add('second');
    await world.uses('second', 100);
    await goesTo(id);
    await world.met('it met the limit there', () =>
      world.model.asked.some(asked => asked.ferret === id && asked.login === 'second'),
    );
    await world.met('the true number is known', async () => (await world.known('second')) === 100);
    for (let looks = 0; looks < 3; looks += 1) await world.look();
    expect(await world.loginOf(id)).toBe('second');
    expect((await world.wardenSaid(id)).filter(said => said.outcome === 'done')).toHaveLength(1);
    expect(await asks(id)).toEqual([]);
  });
});
