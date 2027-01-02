/**
 * THE ROWS of "a ferret leaves its login before the limit", the whole way, for one tool: `sit/move-before-the-limit*.sit.test.ts` run them for
 * the stand-in `claude` and for the pinned Codex (`two-logins-world.ts`). What the ferret did is counted in a file its steps write, and what
 * was said to whom in what the MODEL was asked, not in what the daemon believes.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { type Tool, TwoLoginsWorld } from './two-logins-world.ts';

/** Longer than one round of the Warden for ferrets at work (15 s): a move that would come has come by then. */
const ONE_ROUND_MS = 17_000;

/** `whole`: also the row of every login being full (half a minute more). */
export function beforeTheLimitRows(tool: Tool, run: { readonly skip?: boolean; readonly whole: boolean }): void {
  describe.skipIf(run.skip === true)(`a ferret whose login is nearly used up, on ${tool} (SIT)`, () => {
    let world: TwoLoginsWorld;
    /** Rests on the second login, and is the lead of the ferret at work. */
    let lead = '';
    /** Every ferret of an earlier row: a script plays only for the one its row is about, whatever the others are told meanwhile. */
    const others = new Set<string>();
    const met = async (what: string, is: () => boolean | Promise<boolean>) => await world.met(what, is);
    const knows = async (login: 'first' | 'second', percent: number) =>
      await met(`${String(percent)} is known`, async () => (await world.known(login)) === percent);
    const heard = (ferret: string) => world.model.asked.filter(each => each.ferret === ferret);

    beforeAll(async () => {
      world = await TwoLoginsWorld.start(tool);
      lead = await world.ferret('second', 'begin');
      others.add(lead);
      await world.settles(lead, 'second', 10);
    });
    afterAll(async () => {
      await world?.stop();
    });

    it('at rest: the number its own turn brought moves it to the login with room, and nobody asks the maker for that number', async () => {
      // The maker is asked once when a login is added; what counts is what is asked from here on.
      const asked = world.makerAsked.length;
      await world.uses('first', 96);
      const id = await world.ferret('first', 'begin');
      others.add(id);
      // One turn and it rests: the number of that very turn is known, with no other turn to bring it.
      await world.state(id, 'idle');
      await knows('first', 96);
      await world.freshens(lead, 'second');
      await world.look();
      await met('it is on the other login', async () => (await world.loginOf(id)) === 'second');
      if (tool === 'codex') {
        // Its log came with it and ends with the first login's number, which says nothing about the second (read every 30 s).
        await Bun.sleep(35_000);
        expect(await world.known('second')).toBe(10);
      }
      await world.send(id, 'Say hello again.');
      await met('it works there', () => heard(id).some(each => each.login === 'second'));
      await world.state(id, 'idle');
      expect(world.makerAsked.slice(asked)).not.toContain('first');
    });

    it('at work: it stays at 97, stays inside a step at 98, goes at the break, does no step twice, and its lead hears of no end before the end', async () => {
      const file = (name: string) => path.join(world.daemon.project, name);
      const steps = async () => (await readFile(file('steps.txt'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
      const letGo = async (step: number) => await appendFile(file(`go-${String(step)}`), '');
      const think = Promise.withResolvers<void>();
      const never = Promise.withResolvers<void>();
      let begun = 0;
      let heardAtTheEnd = -1;
      world.model.script = async ({ ferret, login }) => {
        if (others.has(ferret)) return undefined;
        const done = (await steps()).length;
        // It thinks after step 1 until the test lets it go on; its thought after step 2 has no end on the first login.
        if (done === 1) await think.promise;
        if (done === 2 && login === 'first') await never.promise;
        if (done === 3) {
          heardAtTheEnd = heard(lead).length;
          return { say: 'all three steps are done' };
        }
        begun = done + 1;
        const wait = begun < 3 ? `until [ -e go-${String(begun)} ]; do sleep 0.1; done; ` : '';
        return { run: `${wait}echo ${String(begun)} >> steps.txt` };
      };
      await world.uses('first', 97);
      const id = await world.ferret('first', 'begin', { parent: lead });
      await knows('first', 97);
      await letGo(1);
      await met('step 1 is done', async () => (await steps()).length === 1);
      // At a break, at 97.
      await Bun.sleep(ONE_ROUND_MS);
      expect(await world.loginOf(id)).toBe('first');

      await world.uses('first', 98);
      think.resolve();
      await met('step 2 has begun', () => begun === 2);
      await knows('first', 98);
      // Inside a step, at 98.
      await Bun.sleep(ONE_ROUND_MS);
      expect(await world.loginOf(id)).toBe('first');

      await world.freshens(lead, 'second');
      const before = heard(lead).length;
      await letGo(2);
      await met('it is on the other login', async () => (await world.loginOf(id)) === 'second');
      await met('the work is done', async () => (await steps()).length === 3);
      await world.state(id, 'idle');
      never.resolve();
      others.add(id);
      expect(await steps()).toEqual(['1', '2', '3']);
      expect(heardAtTheEnd).toBe(before);
      // What it was told on the other login: a long message goes by a file its pointer names.
      const [first] = heard(id).filter(each => each.login === 'second');
      const told = /(\/[^\s"\\]+\.md)/u.exec(first?.latest ?? '')?.[1] ?? '';
      expect(await readFile(told, 'utf8')).toContain('do none of them again, and go on with your task where you were');
    });

    it.skipIf(!run.whole)('at work with every login full: it stays, works on, and that is said once', async () => {
      const go = Promise.withResolvers<void>();
      let thinks = '';
      world.model.script = async ({ ferret, called }) => {
        if (others.has(ferret)) return undefined;
        if (!called) return { run: 'true' };
        thinks = ferret;
        await go.promise;
        return { say: 'done where it was' };
      };
      // 96 used: the 4 percent left pass the floor of 3, but a login at 95 or more is itself near its limit and takes nobody.
      await world.uses('second', 96);
      await world.send(lead, 'Say hello again.');
      await knows('second', 96);
      await world.uses('first', 98);
      const id = await world.ferret('first', 'begin', { parent: lead });
      await met('it thinks between two steps', () => thinks === id);
      await knows('first', 98);
      await met('it is said', async () => (await world.wardenSaid(id)).length > 0);
      await Bun.sleep(ONE_ROUND_MS);
      expect((await world.wardenSaid(id)).map(each => each.detail)).toEqual([
        expect.stringContaining('Nothing is cut yet; it carries on where it is'),
      ]);
      go.resolve();
      await world.state(id, 'idle');
      expect(await world.loginOf(id)).toBe('first');
    });
  });
}
