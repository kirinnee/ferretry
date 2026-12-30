import { describe, it } from 'bun:test';
import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { ownItems, type ResultNeeds, resultWiring } from '../../../daemon/job-result-wiring.ts';
import type { NoRoundsWhy } from '../../../daemon/lib/work/review-gate.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/**
 * The result item of a tiny job where the OWNER asked for a loop and none could run: the wiring joins the owner's word (`ownerAskedLoop`) with
 * the reason the gate knows (`standing.noRounds`), and the item says so instead of only "Finished without a loop.".
 */
const T = (minute: number): string => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`;
const FERRET = { kind: 'ferret', name: 'Nova', ferret: 'nova' } as const;
const staged = (to: string, minute: number) =>
  ({ type: 'staged', from: null, to, reason: null, lane: null, at: T(minute), actor: FERRET, seq: minute }) as never;
const ID = 'F1' as TaskId;
const JOB: Task = workTask(
  { stage: 'built', triage: triage({ size: 'tiny' }) },
  {
    id: ID,
    title: 'Fix the typing mistake',
    owner: 'nova',
    assignee: null,
    parent: null,
    askedBy: 'person',
    createdAt: T(0),
    history: [
      { type: 'triaged', at: T(0), actor: FERRET, seq: 0 } as never,
      staged('work', 1),
      staged('built', 3),
    ] as never,
  },
);

const raised = async (
  asked: boolean | undefined,
  why: NoRoundsWhy | undefined,
): Promise<readonly { premise: string }[]> => {
  const items: { premise: string }[] = [];
  const wiring = resultWiring({
    store: { get: async () => JOB, workAt: async () => [JOB] },
    now: () => Date.parse(T(30)),
    // The gate remembers nothing here (the task is built, a later done ended its note): the reason is asked again, from the folder and the runtimes.
    standing: async () => ({ kind: 'none' }),
    ...(asked === undefined ? {} : { ownerAskedLoop: async () => asked }),
    whyNoRounds: async () => why,
    ferrets: { get: async () => undefined },
    tail: async () => [],
    find: { find: async () => ({ rows: [], nextCursor: null }), readAgenda: async () => undefined },
    asks: {
      state: async () => 'none',
      raise: async (_entry: string, item: { premise: string }) => void items.push(item),
    },
    topicOf: async () => 'A7',
    tell: async () => 'stopped' as const,
    warn: () => undefined,
  } as unknown as ResultNeeds);
  wiring.moved(ID);
  await wiring.tidy();
  return items;
};

/** Presses "Commit it" as Asks does it: asked before it is recorded, then applied. `stopped`: nobody read what was sent. */
const pressed = async (over: {
  deaf?: { ferret: string; byOwner: boolean } | undefined;
  choice?: string;
  stopped?: boolean;
  words?: string;
  effect?: string;
}) => {
  const items: {
    entry: string;
    about: string;
    premise: string;
    context: string;
    presses: readonly { id: string }[];
    after: string;
  }[] = [];
  const sent: string[] = [];
  const wiring = resultWiring({
    store: { get: async () => JOB, workAt: async () => [JOB] },
    now: () => Date.parse(T(30)),
    standing: async () => ({ kind: 'none' }),
    ferrets: { get: async (id: string) => (id === 'nova' ? { name: 'Nova', state: 'stopped' } : undefined) },
    tail: async () => [],
    find: { find: async () => ({ rows: [], nextCursor: null }), readAgenda: async () => undefined },
    asks: {
      state: async () => 'none',
      raise: async (entry: string, item: object) => void items.push({ entry, ...item } as never),
    },
    topicOf: async () => 'A7',
    tell: async (_ferret: string, text: string) => {
      sent.push(text);
      return over.stopped === true ? 'stopped' : undefined;
    },
    ...('deaf' in over ? { deaf: async () => over.deaf } : {}),
    warn: () => undefined,
  } as unknown as ResultNeeds);
  const entry = `result:F1:${String(Date.parse(T(3)))}`;
  const effect = over.effect ?? 'choose';
  const answer = {
    answer: {
      effect,
      ...(effect === 'choose' ? { choice: over.choice ?? 'commit-it' } : {}),
      ...(over.words === undefined ? {} : { text: over.words }),
    },
    answerId: 'an-1',
    by: 'host',
  } as unknown as ApplyingAnswer;
  const said = await wiring.apply(entry, answer, false);
  if (said === 'applied') await wiring.apply(entry, answer, true);
  return { said, items, sent, again: async (at: string) => await wiring.apply(at, answer, false) };
};

describe('"Commit it" on a result whose ferret does not run', () => {
  it('should reach a ferret that runs or is started for it, and ask nothing more', async () => {
    for (const over of [{}, { deaf: undefined }]) {
      const { said, items, sent } = await pressed(over);
      should(said).equal('applied');
      should(sent).have.length(1);
      should(items).be.empty();
    }
  });

  it('should stay and say what to do when nobody may start its ferret', async () => {
    const { said, items, sent } = await pressed({ deaf: { ferret: 'nova', byOwner: false }, stopped: true });
    should(said).deepEqual({
      refused:
        "Nova has stopped, so nobody commits this yet. Press Resume on Nova's page, then press Commit it here again.",
      kind: 'final',
    });
    should(sent).be.empty();
    should(items).be.empty();
    const his = await pressed({ deaf: { ferret: 'nova', byOwner: true }, stopped: true });
    should((his.said as { refused: string }).refused).startWith('Nova has stopped (you stopped it), so nobody');
    // What needs no ferret is taken as ever.
    const left = await pressed({ deaf: { ferret: 'nova', byOwner: true }, stopped: true, choice: 'leave-it' });
    should(left.said).equal('applied');
    should(left.items).be.empty();
  });

  it('should come back on one item when its ferret did not start after the press, and be pressed again there', async () => {
    const { items, again } = await pressed({ stopped: true });
    should(items).have.length(1);
    should(items[0]).containEql({ about: 'Not heard', context: '' });
    should(items[0]?.premise).equal(
      'Nova has stopped and did not start again, so your answer did not reach it. The change lies in the folder, not committed.',
    );
    should(items[0]?.presses.map(press => press.id)).deepEqual(['commit-it', 'leave-it']);
    should(await again(items[0]?.entry ?? '')).equal('applied');
  });

  it('should lose no words: what he wrote is recorded, and stands on the item that says nobody read it', async () => {
    const commit = await pressed({
      deaf: { ferret: 'nova', byOwner: false },
      stopped: true,
      words: 'With the old title.',
    });
    should(commit.said).equal('applied');
    should(commit.items[0]?.context).equal('You wrote: With the old title.');
    should(commit.items[0]?.after).containEql('Write your words again with your press');
    should((await pressed({ stopped: true })).items[0]?.after).not.containEql('Write your words');
    const wrote = await pressed({ stopped: true, words: 'It is still wrong.', effect: 'reply' });
    should(wrote.items[0]?.presses.map(press => press.id)).deepEqual(['got-it']);
    should(wrote.items[0]?.premise).not.containEql('not committed');
    should(wrote.items[0]?.after).containEql("Press Resume on Nova's page");
  });
});

describe('the result item of a tiny job', () => {
  it('should say why no loop could run when the owner asked for one, though the gate forgot it', async () => {
    const [item] = await raised(true, 'no-git');
    should(item?.premise).equal('You asked for a loop. None could run: the folder has no git.');
    const [one] = await raised(true, 'one-runtime');
    should(one?.premise).equal('You asked for a loop. None could run: this computer has only one runtime.');
  });

  it('should say only that it finished without a loop when he did not ask, when it is not known why, or when nobody decides that here', async () => {
    for (const [asked, why] of [
      [false, 'no-git'],
      [true, undefined],
      [undefined, 'no-git'],
    ] as const) {
      const [item] = await raised(asked, why);
      should(item?.premise).equal('Finished without a loop.');
    }
  });
});

describe('the words of the items a ferret raised itself', () => {
  it('should hold every line that stands over the tabs, once each', async () => {
    const overview = ['The shop is fast', 'Built, not committed yet'].map(text => ({ label: 'Now', text }));
    const read = {
      agenda: {
        ...{
          title: 'The shop',
          premise: 'The shop is fast',
          whereWeAre: 'It takes two seconds.',
          context: 'a plain copy',
        },
        links: { tasks: [ID] },
        rounds: [{ action: { type: 'got-it' }, after: 'x' }],
      },
      page: { overview },
    };
    const rows = [{ id: 'A2', raiser: 'nova', at: T(2), state: 'open' }];
    const find = { find: async () => ({ rows, nextCursor: null }), readAgenda: async () => read } as never;
    // A question that is asked with another ferret's open one is archived, and the owner is asked it all the same.
    const question = {
      ...read,
      agenda: { ...read.agenda, rounds: [{ action: { type: 'choice', options: [] }, after: 'x' }] },
    };
    const joined = (stands: readonly string[]) =>
      ({
        find: async () => ({ rows: [{ ...rows[0], state: 'archived' }], nextCursor: null }),
        readAgenda: async () => question,
        standingItems: async (ferret: string) => (ferret === 'nova' ? stands : []),
      }) as never;
    should((await ownItems(joined(['A2']))('nova', ID))[0]?.open).be.true();
    should((await ownItems(joined([]))('nova', ID))[0]?.open).be.false();
    const [item] = await ownItems(find)('nova', ID);
    should(item?.words.split('\n').filter(line => line !== '')).deepEqual([
      'The shop',
      'The shop is fast',
      'It takes two seconds.',
      'Built, not committed yet',
    ]);
  });
});
