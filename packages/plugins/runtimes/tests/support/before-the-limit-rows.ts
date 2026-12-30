/**
 * THE ROWS of "a ferret leaves its login before the limit", the whole way, for one tool: `sit/move-before-the-limit*.sit.test.ts` run them for
 * the stand-in `claude` and for the pinned Codex (`two-logins-world.ts`). What the ferret did is counted in a file its steps write, and what
 * was said to whom in what the MODEL was asked, not in what the daemon believes.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Tool, TwoLoginsWorld } from './two-logins-world.ts';

/** Longer than one round of the Warden for ferrets at work (15 s): a move that would come has come by then. */
const ONE_ROUND_MS = 17_000;

/** What a ferret asks the owner on the agenda. */
const QUESTION = `title: Which colour does the gate get
newTopic: "The garden gate"
type: choice
overview:
  - {label: You wanted, text: A gate painted before spring}
now: |
  The gate is built and stands in the shed without a colour. The paint is ordered today, so the colour is needed now; the other work on the garden goes on meanwhile.

  Pick one. Both are in stock.
tabs: not-needed
options:
  - {label: Green, detail: The colour of the hedge.}
  - {label: Blue, detail: The colour of the door.}
recommended: Green
why: It is seen less.
after: The paint is ordered.
`;

/** `whole`: also the rows of the nightly walk: something of the owner's open on the ferret, and every login being full. */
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
    const file = (name: string) => path.join(world.daemon.project, name);
    const lines = async (name: string) =>
      (await readFile(file(name), 'utf8').catch(() => '')).split('\n').filter(Boolean);
    /** The logins on which it was told something with these words in it, once for each time; a long message goes by a file its pointer names. */
    const told = async (ferret: string, words: string) => {
      const whole = await Promise.all(
        heard(ferret)
          .filter(each => !each.called)
          .map(async ({ login, latest }) => {
            const at = /(\/[^\s"\\]+\.md)/u.exec(latest)?.[1];
            return { login, text: at === undefined ? latest : await readFile(at, 'utf8').catch(() => latest) };
          }),
      );
      return whole.filter(each => each.text.includes(words)).map(each => each.login);
    };
    const waitFor = (name: string) => `until [ -e ${name} ]; do sleep 0.1; done`;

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
      await world.settles(id, 'first', 96);
      await world.freshens(lead, 'second');
      await world.look();
      await met('it is on the other login', async () => (await world.loginOf(id)) === 'second');
      await world.send(id, 'Say hello again.');
      await met('it works there', () => heard(id).some(each => each.login === 'second'));
      await world.state(id, 'idle');
      expect(world.makerAsked.slice(asked)).not.toContain('first');
    });

    it('at work: it stays at 97, stays inside a step at 98, goes at the break, does no step twice, and its lead hears of no end before the end', async () => {
      const steps = async () => await lines('steps.txt');
      const letGo = async (step: number) => await appendFile(file(`go-${String(step)}`), '');
      const think = Promise.withResolvers<void>();
      const never = Promise.withResolvers<void>();
      let begun = 0;
      // A number Codex wrote before the daemon first looked at the ferret is not taken: small steps bring new ones until it is known.
      let warming = true;
      let heardAtTheEnd = -1;
      world.model.script = async ({ ferret, login }) => {
        if (others.has(ferret)) return undefined;
        if (warming) {
          await Bun.sleep(1_000);
          return { run: 'true' };
        }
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
      warming = false;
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

    it.skipIf(!run.whole)(
      'at work with an open question on the agenda and words in the message box: it goes, both stay, and the answer reaches it once',
      async () => {
        const steps = async () => (await lines('asked.txt')).length;
        await writeFile(file('question.yaml'), QUESTION);
        world.model.script = async ({ ferret, login }) => {
          if (others.has(ferret)) return undefined;
          const done = await steps();
          if (done === 0)
            return {
              run: `fy agenda add --file question.yaml > raised.txt 2>&1; echo >> raised.txt; touch raised; ${waitFor('go-asked')}; echo 1 >> asked.txt`,
            };
          // Small steps until it is moved: each of them ends in a break.
          if (done === 1 && login === 'first') {
            await Bun.sleep(4_000);
            return { run: 'sleep 1' };
          }
          return done === 1 ? { run: 'echo 2 >> asked.txt' } : undefined;
        };
        await world.uses('first', 98);
        // Started by the owner: what a helper asks goes to its lead, not on the agenda.
        const id = await world.ferret('first', 'begin');
        await met('it has asked', async () => await Bun.file(file('raised')).exists());
        const raised = await readFile(file('raised.txt'), 'utf8');
        const question = /\bA\d+\b/u.exec(raised)?.[0];
        if (question === undefined) throw new Error(`the question was not raised: ${raised}`);
        const item = async () => await world.ok('GET', `/v1/agendas/${question}`);
        const asked = await item();
        expect([asked.state, asked.lead]).toEqual(['open', id]);

        const words = 'Not sent yet: "quotes", ä, ’ and\n  a second line with two spaces';
        const box = async (method: string, body?: unknown) => {
          const answer = await world.daemon.call(method, `/v1/ferrets/${id}/shared-draft`, body, undefined, 'cli');
          expect([answer.status, answer.status < 300 ? '' : answer.text]).toEqual([200, '']);
          return answer.json;
        };
        const empty = await box('GET');
        await box('POST', { generation: empty.generation, epoch: empty.epoch, base: empty.rev, text: [words] });

        await world.freshens(lead, 'second');
        expect(await world.loginOf(id)).toBe('first');
        await writeFile(file('go-asked'), '');
        await met('it is on the other login', async () => (await world.loginOf(id)) === 'second');
        await met('it works on', async () => (await steps()) === 2);
        await world.state(id, 'idle');
        expect(await lines('asked.txt')).toEqual(['1', '2']);
        const still = await item();
        expect([still.state, still.etag, still.lead]).toEqual(['open', asked.etag, id]);
        expect((await box('GET')).text).toBe(words);

        const choice = String(still.action.options[0].id);
        const reply = { type: 'choice', choice, text: 'the darker one' };
        await world.ok('POST', `/v1/agendas/${question}/answer`, { etag: still.etag, reply });
        await met('the answer reaches it', async () => (await told(id, 'the darker one')).length > 0);
        await world.state(id, 'idle');
        // Whatever would say it a second time has done so by then.
        await Bun.sleep(ONE_ROUND_MS);
        expect(await told(id, 'the darker one')).toEqual(['second']);
        expect((await item()).state).toBe('answered');
        others.add(id);
      },
    );

    it.skipIf(!run.whole)(
      'at work with an input card open: it stays at its break and nothing is said; the card closed, it hears of that and goes',
      async () => {
        const steps = async () => (await lines('held.txt')).length;
        const say = (method: string, params: unknown, id?: number) =>
          `'${JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, params })}'`;
        const card = { name: 'mine', prompt: 'Which name does the gate get', sensitivity: 'plain' };
        const calls = [
          say(
            'initialize',
            { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'it', version: '1' } },
            1,
          ),
          say('notifications/initialized', {}),
          say('tools/call', { name: 'terminal_request_input', arguments: card }, 2),
        ].join(' ');
        // The tools server lives until its input ends: here until the second answer has come, half a minute at most.
        const answered = `for i in $(seq 1 300); do grep -q '"id":2' card.txt && break; sleep 0.1; done`;
        let thinks = '';
        world.model.script = async ({ ferret, login }) => {
          if (others.has(ferret)) return undefined;
          const done = await steps();
          if (done === 0)
            return {
              run: `fy terminal open mine > open.txt 2>&1; touch card.txt; (printf '%s\\n' ${calls}; ${answered}) | fy mcp serve > card.txt; echo 1 >> held.txt`,
            };
          if (done === 1 && login === 'first') {
            thinks = ferret;
            await Bun.sleep(4_000);
            return { run: 'sleep 1' };
          }
          return done === 1 ? { run: 'echo 2 >> held.txt' } : undefined;
        };
        await world.uses('first', 98);
        const id = await world.ferret('first', 'begin', { parent: lead });
        await met('it is at work after the card was raised', () => thinks === id);
        const { requests } = await world.ok('GET', `/v1/ferrets/${id}/input-requests`);
        const open = (requests as { id: string; state: string }[]).find(each => each.state === 'pending');
        if (open === undefined) throw new Error(`no card was raised: ${await readFile(file('card.txt'), 'utf8')}`);
        await knows('first', 98);
        await world.freshens(lead, 'second');
        await Bun.sleep(ONE_ROUND_MS);
        expect(await world.loginOf(id)).toBe('first');
        expect(await world.wardenSaid(id)).toEqual([]);

        await world.ok('POST', `/v1/ferrets/${id}/input-requests/${open.id}/cancel`, {});
        await world.freshens(lead, 'second');
        await met('it is on the other login', async () => (await world.loginOf(id)) === 'second');
        await met('the work is done', async () => (await steps()) === 2);
        await world.state(id, 'idle');
        expect(await lines('held.txt')).toEqual(['1', '2']);
        expect(await told(id, 'ended without a value')).toHaveLength(1);
        others.add(id);
      },
    );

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
      await world.uses('second', 90);
      await world.send(lead, 'Say hello again.');
      await knows('second', 90);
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
