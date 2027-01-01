/**
 * A FERRET AT ITS LIMIT GOES TO THE OTHER LOGIN BY ITSELF, with nobody pressing, though the number of that login is OLD: the REAL daemon, the REAL
 * `fy`, a REAL terminal, two logins of the stand-in `claude` (`two-logins-world.ts`), the maker's free number a server of the test. The person's own
 * room of 20 percent is written (more than the default), the other login was read at 96 percent a while ago (at most 4 percent could be left), and
 * the maker now says 10 percent: the old number must be read anew before anybody is asked. In the second row the maker answers nothing at all:
 * a login nobody took out counts as usable until it says it is full, so the ferret goes then too.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TwoLoginsWorld } from '../support/two-logins-world.ts';

setDefaultTimeout(300_000);

const RESETS_AT = Math.ceil(Date.now() / 3_600_000) * 3600 + 3 * 3600;
const STALE_MS = 10_000;
/** A row of its own: the number is read at the age the Warden accepts (10 s), and the daemon starts first (about 150 s a row on a test server). */
const ROW_MS = 270_000;

describe.skipIf(process.platform !== 'linux')(
  'a ferret at its limit, the other login has only an old number (SIT)',
  () => {
    let world: TwoLoginsWorld;
    const full = new Set<string>();
    const plans = new Map<string, boolean>();
    let planned = Promise.withResolvers<void>();

    beforeAll(async () => {
      world = await TwoLoginsWorld.start('claude-code');
      // The person's own room (tighter than the default) and the shortest age the Warden accepts for a number.
      await writeFile(
        path.join(world.daemon.home, 'config/warden.yaml'),
        `staleAfterMs: ${String(STALE_MS)}\nautoMove:\n  enabled: true\n  when:\n    - rate_limited\n  minHeadroomPercent: 20\n`,
      );
      world.model.script = async ({ ferret, login }) => {
        while (!plans.has(ferret)) await planned.promise;
        if (login !== undefined && full.has(login)) return { act: 'limit', resetsAt: RESETS_AT };
        return { say: 'It is done.' };
      };
    });
    afterAll(async () => await world?.stop());

    const start = async (login: 'first' | 'second'): Promise<string> => {
      const id = await world.ferret(login, 'begin');
      plans.set(id, true);
      planned.resolve();
      planned = Promise.withResolvers<void>();
      await world.state(id, 'idle');
      return id;
    };
    const said = async (id: string): Promise<string> => JSON.stringify(await world.wardenSaid(id));

    /** The second login is read at `before` percent, gets old, and the maker then says `now` (or nothing); the ferret on the first login meets its limit. */
    const arrange = async (before: number, now: number | 'silent'): Promise<string> => {
      const resting = await start('second');
      await world.uses('second', before);
      await world.send(resting, 'Say hello.');
      await world.met(`the ${String(before)} percent is known`, async () => (await world.known('second')) === before);
      await Bun.sleep(STALE_MS + 2_000);
      if (now === 'silent') world.makerSilent(true);
      else await world.uses('second', now);
      const ferret = await start('first');
      full.add('first');
      await world.uses('first', 100);
      await world.send(ferret, 'Go on.');
      return ferret;
    };

    it(
      'reads the old number anew and moves it by itself, with no question, when the maker says 10 percent',
      async () => {
        const ferret = await arrange(96, 10);
        const asked = world.makerAsked.length;
        await world.met('it is on the other login', async () => {
          await world.look();
          return (await world.loginOf(ferret)) === 'second';
        });
        expect(world.makerAsked.length).toBeGreaterThan(asked);
        expect(await said(ferret)).not.toContain('asked');
      },
      ROW_MS,
    );

    it(
      'moves it by itself when the maker answers no number at all',
      async () => {
        // 50 percent read a while ago: at most 50 left, room enough over the 20 the person wrote, and the number cannot be had again.
        const ferret = await arrange(50, 'silent');
        await world.met('it is on the other login', async () => {
          await world.look();
          return (await world.loginOf(ferret)) === 'second';
        });
        expect(await said(ferret)).not.toContain('asked');
      },
      ROW_MS,
    );
  },
);
