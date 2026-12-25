import { describe, it } from 'bun:test';
import should from 'should';
import type { RepairPressed, Task, TaskId } from '../../../contract/index.ts';
import { resultWiring, type ResultNeeds } from '../../../daemon/job-result-wiring.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const ID = 'F1' as TaskId;
const ACTOR = { kind: 'ferret', name: 'Nova', ferret: 'nova' } as const;
const at = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const job: Task = workTask(
  { stage: 'work' as never, triage: triage({ size: 'medium' as never }) },
  {
    id: ID,
    title: 'Limits',
    owner: 'nova',
    assignee: null,
    parent: null,
    askedBy: 'person',
    createdAt: at(0),
    history: [{ type: 'triaged', at: at(0), actor: ACTOR, seq: 0 }, { type: 'staged', to: 'work', at: at(1), actor: ACTOR, seq: 1 }] as never,
  },
);
const PASS = { at: 5_000, words: 'It passed.', checks: ['unit tests'], notes: ['one unused import'] };
const choose = (choice: string) => ({ answerId: 'a1', answer: { effect: 'choose', choice } }) as never;

const rig = (repair?: ResultNeeds['repair']) => {
  const seen = { items: [] as { entry: string; item: Record<string, unknown> }[], warned: [] as string[] };
  const needs = {
    store: { workAt: async () => [], get: async () => job },
    now: () => 0,
    standing: async () => ({ kind: 'none' }),
    ferrets: { get: async () => undefined },
    tail: async () => [],
    find: { find: async () => ({ rows: [], next: null }), readAgenda: async () => undefined },
    asks: {
      raise: async (entry: string, item: Record<string, unknown>) => void seen.items.push({ entry, item }),
      state: async () => 'none',
      raisedSince: async () => false,
    },
    topicOf: async () => 'topic',
    tell: async () => undefined,
    warn: (message: string) => void seen.warned.push(message),
    ...(repair === undefined ? {} : { repair }),
  } as unknown as ResultNeeds;
  return { seen, wiring: resultWiring(needs) };
};

describe('the result item of a loop, as the board wires it', () => {
  it('should raise it with "Repair them all" beside "Got it" when there are notes, and "Got it" alone without', async () => {
    const { seen, wiring } = rig();
    await wiring.handIn(ID, PASS);
    await wiring.handIn(ID, { ...PASS, at: 6_000, notes: [] });
    should(seen.items.map(each => (each.item.presses as { id: string }[]).map(press => press.id))).eql([
      ['got-it', 'repair-all'],
      ['got-it'],
    ]);
    should(seen.items[0]?.item).match({ recommended: 'got-it', about: 'Done' });
  });

  it('should give the press to the repairer once it is committed, and nothing else does', async () => {
    const asked: string[] = [];
    const { wiring } = rig(async task => (asked.push(task), { kind: 'started', ferret: 'fixer' }));
    should(await wiring.apply('result:F1:5000', choose('repair-all'), false)).equal('applied');
    should(await wiring.apply('result:F1:5000', choose('got-it'), true)).equal('applied');
    should(asked).eql([]);
    await wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(asked).eql(['F1']);
    should(await wiring.apply('no-review:F1:v1', choose('repair-all'), true)).be.undefined();
  });

  it('should say so when the repair is refused, and be quiet when nobody repairs or nothing is to do', async () => {
    const refused = rig(async (): Promise<RepairPressed> => ({ kind: 'refused', why: 'no runtime' }));
    await refused.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(refused.seen.warned[0]).containEql('no runtime');
    const none = rig();
    await none.wiring.apply('result:F1:5000', choose('repair-all'), true);
    const idle = rig(async () => undefined);
    await idle.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(none.seen.warned.concat(idle.seen.warned)).eql([]);
  });
});
