/**
 * A FERRET LEAVES ITS LOGIN BEFORE THE LIMIT, the whole way: the REAL daemon, the REAL `fy`, a REAL terminal, two logins of the stand-in
 * `claude` and a stand-in of its maker (`two-logins-world.ts`).
 */
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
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
    await world.uses('first', 96);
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

  it('at work: it stays at 97, stays inside a step at 98, goes at the break, and does no step twice, and its lead hears of no end before the end', async () => {
    const project = world.daemon.project;
    const done = path.join(project, 'steps.txt');
    const steps = async () => (await readFile(done, 'utf8').catch(() => '')).split('\n').filter(line => line !== '');
    // Steps 1 and 2 end when the test lets them; the model thinks after step 1 until the test lets it.
    const open = async (name: string) => await appendFile(path.join(project, name), '');
    const think = Promise.withResolvers<void>();
    const never = Promise.withResolvers<void>();
    const worker = Promise.withResolvers<string>();
    let lead = '';
    let begun = 0;
    let heardAtTheEnd = -1;
    const leadHeard = () => world.model.asked.filter(each => each.ferret === lead).length;
    world.model.script = async ({ ferret, login }) => {
      if (lead === '' || ferret === lead || ferret !== (await worker.promise)) return undefined;
      const count = (await steps()).length;
      if (count === 1) await think.promise;
      // The thought after step 2 on the first login never ends: only a move brings the work on.
      if (count === 2 && login === 'first') await never.promise;
      if (count === 3) {
        heardAtTheEnd = leadHeard();
        return { say: 'all three steps are done' };
      }
      const step = String(count + 1);
      begun = count + 1;
      return { run: `${count < 2 ? `until [ -e go-${step} ]; do sleep 0.1; done; ` : ''}echo ${step} >> steps.txt` };
    };
    await world.uses('first', 97);
    lead = await world.ferret('second', 'begin');
    await world.state(lead, 'idle');
    const before = leadHeard();
    const id = await world.ferret('first', 'begin', { parent: lead });
    worker.resolve(id);
    await open('go-1');
    await eventually(
      'step 1 is done',
      async () => (await steps()).length === 1,
      () => world.why(),
    );
    await eventually(
      '97 is known',
      async () => (await world.known('first')) === 97,
      () => world.why(),
    );
    // At a break, at 97, for longer than one round.
    await Bun.sleep(17_000);
    expect(await world.loginOf(id)).toBe('first');

    await world.uses('first', 98);
    think.resolve();
    await eventually(
      'step 2 has begun',
      () => begun === 2,
      () => world.why(),
    );
    await eventually(
      '98 is known',
      async () => (await world.known('first')) === 98,
      () => world.why(),
    );
    // Inside a step, at 98, for longer than one round.
    await Bun.sleep(17_000);
    expect(await world.loginOf(id)).toBe('first');

    await open('go-2');
    await eventually(
      'it is on the other login',
      async () => (await world.loginOf(id)) === 'second',
      () => world.why(),
    );
    await eventually(
      'the work is done',
      async () => (await steps()).length === 3,
      () => world.why(),
    );
    await world.state(id, 'idle');
    never.resolve();
    expect(await steps()).toEqual(['1', '2', '3']);
    // Nobody was told that it had finished while it was being moved.
    expect(heardAtTheEnd).toBe(before);
  });
});
