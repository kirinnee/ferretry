import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AnswersFile,
  MAX_TASK_NOTE_LENGTH,
  type RepairPressed,
  type ResultRepairTaker,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
import { checkItemWords } from '@ferretry/core-asks/contract/v2/testing';
import { AnswerFeed } from '../../../daemon/adapters/answer-feed.ts';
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
    history: [
      { type: 'triaged', at: at(0), actor: ACTOR, seq: 0 },
      { type: 'staged', to: 'work', at: at(1), actor: ACTOR, seq: 1 },
    ] as never,
  },
);
const PASS = { at: 5_000, words: 'It passed.', checks: ['unit tests'], notes: ['one unused import'] };
const choose = (choice: string, by = 'host') => ({ answerId: 'a1', by, answer: { effect: 'choose', choice } }) as never;

const rig = (repair?: ResultRepairTaker['repair']) => {
  const seen = {
    items: [] as { entry: string; item: Record<string, unknown> }[],
    warned: [] as string[],
    noted: [] as { text: string; requestId: string }[],
    /** By its key, as the mailbox keeps one message for one key. */
    told: new Map<string, string>(),
    deaf: false,
    /** Its ferret is stopped and does not start: nobody reads what is sent. */
    stopped: false,
    /** Who repairs now: a test takes it away, as when Loops is switched off. */
    repairs: repair,
    /** None while topics are off. */
    topic: 'topic' as string | undefined,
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
    topicOf: async () => seen.topic,
    tell: async (ferret: string, text: string, key: string) => {
      if (seen.deaf) throw new Error('the mailbox is shut');
      if (seen.stopped) return 'stopped';
      seen.told.set(key, `${ferret}: ${text}`);
      return undefined;
    },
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

  it('should raise it with the same two presses and no topic while topics are off', async () => {
    const { seen, wiring } = rig(async () => ({ kind: 'started', ferret: 'fixer' }));
    seen.topic = undefined;
    await wiring.handIn(ID, PASS);
    const item = seen.items[0]?.item as { topic?: string; presses: { id: string }[] };
    should(seen.items).have.length(1);
    should(item.topic).equal(undefined);
    should(item.presses.map(press => press.id)).eql(['got-it', 'repair-all']);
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
    should(((seen.items[0]?.item.presses ?? []) as { id: string }[]).map(press => press.id)).eql([
      'got-it',
      'repair-all',
    ]);
    seen.repairs = undefined;
    await wiring.apply('result:F1:5000', choose('repair-all'), true);
    should(seen.noted.at(-1)?.text).containEql('nobody repairs small notes on this machine');
  });

  it('should take a press from the owner alone: a lead may not start a repair or put the result away for them', async () => {
    const pressed: string[] = [];
    const { wiring } = rig(async task => {
      pressed.push(task);
      return { kind: 'started', ferret: 'fay' };
    });
    for (const choice of ['repair-all', 'got-it'])
      should(await wiring.apply('result:F1:5000', choose(choice, 'nova'), false)).match({ kind: 'final' });
    should(await wiring.apply('result:F1:5000', choose('something-else'), false)).match({ kind: 'final' });
    should(pressed).eql([]);
  });
  it('should refuse the press before it is recorded while nobody repairs, so the item stays and no press is lost', async () => {
    const { seen, wiring } = rig();
    should(await wiring.apply('result:F1:5000', choose('repair-all'), false)).match({
      refused: /press again/u,
      kind: 'transient',
    });
    should(await wiring.apply('result:F1:5000', choose('got-it'), false)).equal('applied');
    seen.repairs = async () => ({ kind: 'started', ferret: 'fixer' });
    should(await wiring.apply('result:F1:5000', choose('repair-all'), false)).equal('applied');
  });

  it('should hand a recorded press nobody took to the task’s ferret, once, and never throw', async () => {
    const broken = rig(async () => await Promise.reject(new Error('the book is locked')));
    for (const _time of [1, 2])
      should(await broken.wiring.apply('result:F1:5000', choose('repair-all'), true)).equal('applied');
    should([...broken.seen.told.keys()]).eql(['result-repair-a1']);
    should(broken.seen.told.get('result-repair-a1')).match(
      /^nova: Repair the small notes of &F1 yourself: .*fy task show F1.*Why: the book is locked$/u,
    );
    should(new Set(broken.seen.noted.map(each => each.requestId))).eql(new Set(['repair-a1']));
    should(broken.seen.noted[0]?.text).match(/could not start: .*the book is locked.*Its ferret was asked/u);

    const nobody = rig();
    should(await nobody.wiring.apply('result:F1:5000', choose('repair-all'), true)).equal('applied');
    should([...nobody.seen.told.keys()]).eql(['result-repair-a1']);

    // Not even the ferret can be told: said in the log, and the note does not claim it.
    const deaf = rig();
    deaf.seen.deaf = true;
    should(await deaf.wiring.apply('result:F1:5000', choose('repair-all'), true)).equal('applied');
    should(deaf.seen.warned[0]).containEql('could not be told');
    should(deaf.seen.noted[0]?.text).not.containEql('was asked');
  });

  it('should come back on one item when nobody took the press and its ferret is stopped too', async () => {
    const { seen, wiring } = rig();
    seen.stopped = true;
    should(await wiring.apply('result:F1:5000', choose('repair-all'), true)).equal('applied');
    should(seen.items).have.length(1);
    should(seen.items[0]?.item).containEql({ about: 'Not heard', context: 'You pressed: Repair them all' });
    should(seen.items[0]?.item.after).containEql('ask it there to repair the small notes');
    should(seen.noted[0]?.text).not.containEql('was asked');
    // That item only wants to be read: its Got it is taken, and it has no press to repair.
    const entry = seen.items[0]?.entry ?? '';
    should(await wiring.apply(entry, choose('got-it'), false)).equal('applied');
    for (const committed of [false, true])
      should(await wiring.apply(entry, choose('repair-all'), committed)).match({ kind: 'final' });
  });

  it('should tell the owner nothing of the words of another ferret that reached nobody: they were not theirs', async () => {
    const { seen, wiring } = rig();
    seen.stopped = true;
    const reply = (by: string) => ({ answerId: 'a2', by, answer: { effect: 'reply', text: 'Looks fine.' } }) as never;
    should(await wiring.apply('result:F1:5000', reply('nova'), true)).equal('applied');
    should(seen.items).be.empty();
    should(seen.warned[0]).containEql('the words of another ferret');
    should(await wiring.apply('result:F1:5000', reply('host'), true)).equal('applied');
    should(seen.items[0]?.item).containEql({ about: 'Not heard', context: 'You wrote: Looks fine.' });
  });

  it('should stay short enough to be sent, with what to do first, however long the reason is', async () => {
    const { seen, wiring } = rig(async () => await Promise.reject(new Error('git said no\n'.repeat(400))));
    should(await wiring.apply('result:F1:5000', choose('repair-all'), true)).equal('applied');
    const told = seen.told.get('result-repair-a1') ?? '';
    should(told.length).be.belowOrEqual(300);
    should(told).startWith('nova: Repair the small notes');
    should(seen.noted[0]?.text.length ?? 0).be.belowOrEqual(MAX_TASK_NOTE_LENGTH);
  });

  it('should only note a press the program goes on with by itself, or that is over: two must not repair the same notes', async () => {
    const answers: RepairPressed[] = [
      { kind: 'refused', why: 'git said no. It is tried again for 10 minutes.' },
      { kind: 'waits', why: 'all loops are stopped' },
      { kind: 'nothing', why: 'this result was repaired already' },
    ];
    for (const answer of answers) {
      const { seen, wiring } = rig(async () => answer);
      await wiring.apply('result:F1:5000', choose('repair-all'), true);
      should(seen.noted).have.length(1);
      should(seen.told.size).equal(0);
    }
  });

  it('should not hold the answer behind it back: a press that breaks and the next answer go through in one drain', async () => {
    const { seen, wiring } = rig(async () => await Promise.reject(new Error('the book is locked')));
    const row = (sequence: number, answer: object) => ({
      answerId: `an_${String(sequence)}`,
      ask: `A${String(sequence)}`,
      by: 'host',
      sequence,
      answer,
      at: at(5),
    });
    const rows = [row(1, { effect: 'choose', choice: 'repair-all' }), row(2, { effect: 'clarify', text: 'Thank you' })];
    let state: AnswersFile = { format: 1, cursor: null, retrying: null };
    const feed = new AnswerFeed(
      { answers: async () => ({ rows, next: null }) } as never,
      {
        read: async () => state,
        write: async (next: AnswersFile) => {
          state = next;
        },
      } as never,
      // As the Board's own feed reads it: a throw is a refusal that is tried again, and it would stop the drain here.
      async answer => {
        const applied = await wiring
          .apply('result:F1:5000', answer, true)
          .catch((error: unknown) => ({ refused: String(error) }));
        return applied === 'applied' ? 'applied' : { refused: JSON.stringify(applied), retry: true };
      },
      async () => undefined,
      { warn: () => undefined },
      () => 0,
    );
    should(await feed.drain()).equal(2);
    should(state.retrying).equal(null);
    should([...seen.told.values()].at(-1)).containEql('Thank you');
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
