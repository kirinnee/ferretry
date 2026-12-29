import { describe, expect, test } from 'bun:test';
import { seconds } from '@ferretry/std';
import { buildOwnerItems } from '../../daemon/lib/items/wiring.ts';
import { heldAskKey } from '../../contract/index.ts';
import { itemsRig } from '../support/items-rig.ts';

const HOLD = { ask: 'loops.trip:F12:g2:3', words: 'The same needs stayed open. (same-needs-open)' };

const build = (conversation: () => unknown) => {
  const rig = itemsRig();
  const warned: { what: string; detail: unknown }[] = [];
  const jobs: { id: string; schedule: { every: unknown }; run: () => Promise<void> }[] = [];
  const kernel = {
    log: { warn: (what: string, detail: unknown) => warned.push({ what, detail }) },
    jobs: { add: (job: (typeof jobs)[number]) => jobs.push(job) },
  };
  const wiring = buildOwnerItems({
    kernel: kernel as never,
    watches: {
      waiting: async () => [],
      facts: async () => undefined,
      startedAlone: async () => [],
      startAlone: async () => false,
      turnedAway: async () => undefined,
    },
    runs: {
      tripped: async () => [{ task: 'F12', generation: 2, lead: 'fy-lead', state: 'tripped' }] as never,
      get: async () => ({ lead: 'fy-lead' }) as never,
    },
    board: { hold: async () => ({ stage: 'stalled', hold: HOLD }) },
    ferrets: { leadStanding: async () => 'live' as const },
    asks: () => rig.port as never,
    conversation: conversation as never,
  });
  return { rig, warned, jobs, wiring };
};

describe('the owner items, wired into the plugin', () => {
  test('one job every 15 seconds runs the pass, and it raises the item of a stopped loop', async () => {
    const w = build(() => undefined);
    expect(w.jobs).toHaveLength(1);
    expect(w.jobs[0]?.id).toBe('loops-owner-items');
    expect(w.jobs[0]?.schedule).toEqual({ every: seconds(15) });
    expect(w.rig.raised).toHaveLength(0);
    await w.jobs[0]?.run();
    expect(w.rig.raised.map(each => each.key)).toEqual([heldAskKey('F12', 2, 3)]);
  });

  test('a kick looks at the items now without waiting for the job, and never throws', async () => {
    const w = build(() => undefined);
    expect(w.rig.raised).toHaveLength(0);
    expect(() => w.wiring.kick()).not.toThrow();
    // nobody calls reconcile: only the kick can have started the pass
    for (let tries = 0; tries < 200 && w.rig.raised.length === 0; tries += 1) await Bun.sleep(5);
    expect(w.rig.raised.map(each => each.key)).toEqual([heldAskKey('F12', 2, 3)]);
  });

  test('words the owner typed are told to the lead; when the daemon refuses the message it is said in the log, with who and why', async () => {
    const w = build(() => ({ send: async () => ({ ok: false, error: { code: 'ferret-ended' } }) }));
    await w.wiring.items.reconcile();
    const apply = w.rig.state.source?.apply as unknown as (a: unknown) => Promise<{ refused: string }>;
    const refused = await apply({
      answerId: 'an_00000000000000000000000b',
      raiseKey: heldAskKey('F12', 2, 3),
      answer: { effect: 'approve', text: 'please look again' },
    });
    expect(refused.refused).toContain('please look again');
    expect(w.warned).toEqual([
      { what: 'loops: a round message was refused', detail: { ferret: 'fy-lead', code: 'ferret-ended' } },
    ]);
  });
});
