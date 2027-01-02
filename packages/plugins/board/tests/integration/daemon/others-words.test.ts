import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { Instant } from '@ferretry/std';
import { fixedClock } from '@ferretry/kernel/testing';
import { type Task, toReadOf, type WorkWord } from '../../../contract/index.ts';
import { as, boot, makeTask } from './harness.ts';

/** WHAT LOOPS HAS TO SAY, over the real Board half and its real store: it names what is true at each look, and the Board does the rest. No item is ever raised. */
const FERRET = ferretId('f1');
const LEAD = ferretId('f0');
const MINUTE = 60_000;

const world = async () => {
  const clock = fixedClock('2026-12-08T12:00:00.000Z');
  const ferrets = new FakeFerrets();
  Object.assign(ferrets, { rosterComplete: async () => true });
  const talk = fakeConversation({ now: () => clock.now() as Instant });
  ferrets.add({ id: LEAD, name: 'sky', folder: '/work/f0', mode: 'interactive' });
  const base = await boot({
    clock,
    pluginInventory: () => [{ id: 'agenda', version: '5.0.0', core: false, on: true }],
    uses: { conversation: talk },
    realFerrets: { plugins: [], fakes: { ferrets } },
  });
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const { id } = await makeTask(base.host, { title: 'Water the garden' });
  const word = (over: Partial<WorkWord> = {}): WorkWord => ({
    ...{ task: id as WorkWord['task'], key: 'one', since: clock.now(), ferret: FERRET },
    what: 'its loop has a result that its lead has not read',
    ...{ line: 'You have a result.', leadLine: 'Nova has a result.', toRead: 'The result waits for Nova.' },
    ...over,
  });
  const heard = async (ferret: typeof FERRET) => (await talk.sends(ferret)).sends.map(each => each.message);
  return {
    ...{ base, clock, word },
    /** `ended`: it ended by itself; without it the ferret runs. `parent`: another one started it. */
    nova: (over: { readonly ended?: true; readonly parent?: true }) =>
      ferrets.add({
        // A ferret of a person hears the Board for itself; one another ferret started does not, its interactive lead does.
        ...{ id: FERRET, name: 'nova', folder: '/work/f1', mode: over.parent === undefined ? 'interactive' : 'auto' },
        ...(over.parent === undefined ? {} : { parent: LEAD }),
        ...(over.ended === undefined
          ? {}
          : { state: 'stopped' as const, stateAt: clock.now(), cause: { kind: 'completed' } as never }),
      }),
    looks: async (kind: 'loop-result' | 'loop-stuck', words: readonly WorkWord[], times = 8) => {
      for (let look = 0; look < times; look += 1) {
        await clock.advance(6 * MINUTE);
        await base.board().say?.(kind, words);
        await base.host.settle();
      }
    },
    stands: async () => {
      const { task } = (await base.host.request('GET', `/v1/board/tasks/${id}`, { headers: as('owner') })).json<{
        task: Task;
      }>();
      const items = base.everyAsk().filter(ask => ask.raisedBy === 'daemon');
      return { itself: await heard(FERRET), lead: await heard(LEAD), toRead: toReadOf(task), items: items.length };
    },
  };
};

describe('what Loops has to say about a ferret’s work', () => {
  test('its ferret hears it once, and when nobody did anything it stands on the task, until Loops names it no more', async () => {
    const w = await world();
    w.nova({});
    const word = w.word();
    await w.looks('loop-result', [word]);
    const { toRead, ...told } = await w.stands();
    expect(told).toEqual({ itself: ['You have a result.'], lead: [], items: 0 });
    expect(toRead.join('\n')).toContain('The result waits for Nova.');
    await w.looks('loop-result', [], 1);
    expect((await w.stands()).toRead).toEqual([]);
    // A second one is said again.
    await w.looks('loop-result', [w.word({ key: 'two', since: w.clock.now() })], 1);
    expect((await w.stands()).itself).toHaveLength(2);
    await w.base.host.stop();
  });

  test('one that another ferret started: the one above it hears it, and reads whose work it is', async () => {
    const w = await world();
    w.nova({ ended: true, parent: true });
    await w.looks('loop-stuck', [w.word({ startsNobody: true })]);
    expect(await w.stands()).toMatchObject({ itself: [], lead: ['Nova has a result.'], items: 0 });
    await w.base.host.stop();
  });

  test('nobody is started for a loop that stands still: with nobody that runs it is on the task', async () => {
    const w = await world();
    w.nova({ ended: true });
    await w.looks('loop-stuck', [w.word({ startsNobody: true })], 1);
    const { toRead, ...told } = await w.stands();
    expect(told).toEqual({ itself: [], lead: [], items: 0 });
    expect(toRead).toHaveLength(1);
    await w.base.host.stop();
  });

  test('what no ferret can change is on the task at the first look, and nobody is told', async () => {
    const w = await world();
    w.nova({});
    await w.looks('loop-stuck', [w.word({ startsNobody: true, forNobody: true })], 1);
    const { toRead, ...told } = await w.stands();
    expect(told).toEqual({ itself: [], lead: [], items: 0 });
    expect(toRead).toHaveLength(1);
    // The other kind has nothing to say, and takes away only its own.
    await w.looks('loop-result', [], 1);
    expect((await w.stands()).toRead).toHaveLength(1);
    // After a restart Loops has not seen it long enough to know: nothing is over by that.
    await w.base.board().say?.('loop-stuck', [], () => true);
    expect((await w.stands()).toRead).toHaveLength(1);
    await w.looks('loop-stuck', [], 1);
    expect((await w.stands()).toRead).toEqual([]);
    await w.base.host.stop();
  });
});
