import { describe, it } from 'bun:test';
import should from 'should';
import type { RepairPressed, ResultRepairTaker, Task, TaskId } from '../../../contract/index.ts';
import { checkItemWords } from '@ferretry/core-asks/contract/v2/testing';
import { type ResultNeeds, resultWiring } from '../../../daemon/job-result-wiring.ts';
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

const rig = (repair?: ResultRepairTaker['repair']) => {
  const seen = {
    items: [] as { entry: string; item: Record<string, unknown> }[],
    warned: [] as string[],
    noted: [] as { text: string; requestId: string }[],
    /** Who repairs now: a test takes it away, as when Loops is switched off. */
    repairs: repair,
  };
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
    note: async (_task: TaskId, text: string, requestId: string) => void seen.noted.push({ text, requestId }),
    repairer: () => (seen.repairs === undefined ? undefined : { repair: seen.repairs }),
  } as unknown as ResultNeeds;
  return { seen, wiring: resultWiring(needs) };
};

describe('the result item of a loop, as the board wires it', () => {
  it('should raise it with "Repair them all" beside "Got it" when there are notes, and "Got it" alone without', async () => {
    const { seen, wiring } = rig(async () => ({ kind: 'started', ferret: 'fixer' }));
    await wiring.handIn(ID, PASS);
    await wiring.handIn(ID, { ...PASS, at: 6_000, notes: [] });
    should(seen.items.map(each => (each.item.presses as { id: string }[]).map(press => press.id))).eql([
      ['got-it', 'repair-all'],
      ['got-it'],
    ]);
    should(seen.items[0]?.item).match({ recommended: 'got-it', about: 'Done' });
  });

  it('should list the notes and offer "Got it" alone while nobody here repairs them', async () => {
    const { seen, wiring } = rig();
    await wiring.handIn(ID, PASS);
    const item = seen.items[0]?.item as { context: string; presses: { id: string }[] };
    should(item.presses.map(press => press.id)).eql(['got-it']);
    should(item.context).containEql('- one unused import');
  });

  it('should ask who repairs when the item is raised and again at the press, for Loops comes and goes', async () => {
    const { seen, wiring } = rig();
    seen.repairs = async () => ({ kind: 'started', ferret: 'fixer' });
    await wiring.handIn(ID, PASS);
    should((seen.items[0]?.item.presses as { id: string }[]).map(press => press.id)).eql(['got-it', 'repair-all']);
    seen.repairs = undefined;
    await wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(seen.noted[0]?.text).containEql('nobody repairs small notes on this machine');
  });

  it('should refuse the press before it is recorded while nobody repairs, so the item stays and no press is lost', async () => {
    const { seen, wiring } = rig();
    should(await wiring.apply('result:F1:5000', choose('repair-all'), false)).match({ refused: /press again/u, kind: 'transient' });
    should(await wiring.apply('result:F1:5000', choose('got-it'), false)).equal('applied');
    seen.repairs = async () => ({ kind: 'started', ferret: 'fixer' });
    should(await wiring.apply('result:F1:5000', choose('repair-all'), false)).equal('applied');
    // Recorded, and the repairer breaks: the answers feed must see it break, so it asks again.
    seen.repairs = async () => await Promise.reject(new Error('the book is locked'));
    await should(wiring.apply('result:F1:5000', choose('repair-all'), true)).be.rejectedWith('the book is locked');
    should(seen.noted).eql([]);
  });

  it('should hold no command, path, file name or check name in what it raises', async () => {
    const { seen, wiring } = rig();
    await wiring.handIn(ID, { ...PASS, checks: ['bun test packages/x/tests/a.test.ts', 'tsc'] });
    const item = seen.items[0]?.item as { premise: string; context: string; whereWeAre: string };
    checkItemWords({ premise: item.premise, context: item.context, 'where we are': item.whereWeAre });
    should(item.context).containEql('Its 2 checks passed.').and.not.containEql('a.test.ts');
  });

  it('should give the press to the repairer once it is committed, and nothing else does', async () => {
    const asked: string[] = [];
    const { wiring } = rig(async (task, pass) => {
      asked.push(`${task}@${String(pass)}`);
      return { kind: 'started', ferret: 'fixer' };
    });
    should(await wiring.apply('result:F1:5000', choose('repair-all'), false)).equal('applied');
    should(await wiring.apply('result:F1:5000', choose('got-it'), true)).equal('applied');
    should(asked).eql([]);
    await wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(asked).eql(['F1@5000']);
    should(await wiring.apply('no-review:F1:v1', choose('repair-all'), true)).be.undefined();
  });

  it('should say so when the repair is refused, and be quiet when nobody repairs or nothing is to do', async () => {
    const refused = rig(async (): Promise<RepairPressed> => ({ kind: 'refused', why: 'no runtime' }));
    await refused.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(refused.seen.warned[0]).containEql('no runtime');
    should(refused.seen.noted).eql([{ text: '"Repair them all" could not start: no runtime', requestId: 'repair-a1' }]);
    const none = rig();
    await none.wiring.apply('result:F1:5000', choose('repair-all'), true);
    const idle = rig(async (): Promise<RepairPressed> => ({ kind: 'nothing', why: 'there is nothing to repair' }));
    await idle.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(none.seen.warned.concat(idle.seen.warned)).eql([]);
  });

  it('should tell the owner on the task why a press came to nothing, once even when the answer is replayed', async () => {
    const old = rig(async () => ({ kind: 'nothing', why: 'a newer result has replaced this one' }));
    await old.wiring.apply('result:F1:5000', choose('repair-all'), true);
    await old.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(old.seen.noted.map(each => each.requestId)).eql(['repair-a1', 'repair-a1']);
    should(old.seen.noted[0]?.text).equal('"Repair them all" did nothing: a newer result has replaced this one');
    const nobody = rig();
    await nobody.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(nobody.seen.noted[0]?.text).containEql('nobody repairs small notes');
    const started = rig(async () => ({ kind: 'started', ferret: 'fixer' }));
    await started.wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(started.seen.noted).eql([]);
  });
});
