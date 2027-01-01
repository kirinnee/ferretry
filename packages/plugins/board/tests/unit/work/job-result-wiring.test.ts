import { describe, it } from 'bun:test';
import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import type { Task, TaskId } from '../../../contract/index.ts';
import { itemsNaming, ownItems, type ResultNeeds, resultWiring } from '../../../daemon/job-result-wiring.ts';
import type { NoRoundsWhy } from '../../../daemon/lib/work/review-gate.ts';
import { roadRig } from '../../support/road.ts';
import { workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/**
 * The result of a tiny job where the OWNER asked for a loop and none could run: the wiring joins the owner's word (`ownerAskedLoop`) with
 * the reason the gate knows (`standing.noRounds`), and the task says so instead of only "Finished without a loop.".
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

/** The wiring over a task whose ferret runs, or whose nobody does; what went out, and what stands on the task. */
const world = (over: Partial<ResultNeeds> = {}, hears: readonly string[] = []) => {
  const left: { line: string; toRead: string; key: string }[] = [];
  const road = roadRig({
    ...{ now: Date.parse(T(30)), hears: new Set(hears), above: {}, names: { nova: 'Nova' }, warned: [] },
  });
  const wiring = resultWiring({
    store: { get: async () => JOB, workAt: async () => [JOB] },
    now: () => Date.parse(T(30)),
    // The gate remembers nothing here (the task is built, a later done ended its note): the reason is asked again, from the folder and the runtimes.
    standing: async () => ({ kind: 'none' }),
    ferrets: {
      get: async (id: string) =>
        id === 'nova' ? { name: 'Nova', state: hears.includes(id) ? 'idle' : 'stopped' } : undefined,
    },
    tail: async () => [],
    find: { find: async () => ({ rows: [], nextCursor: null }), readAgenda: async () => undefined },
    asks: { state: async () => 'none' },
    door: road.door(),
    above: async () => [],
    unread: {
      tasks: async () => [],
      put: async (_task: TaskId, line: string, toRead: string, key: string) => void left.push({ line, toRead, key }),
      end: async () => undefined,
    },
    warn: () => undefined,
    ...over,
  } as unknown as ResultNeeds);
  return { wiring, left, sent: road.sent };
};

const result = async (asked: boolean | undefined, why: NoRoundsWhy | undefined): Promise<string | undefined> => {
  const { wiring, left } = world({
    ...(asked === undefined ? {} : { ownerAskedLoop: async () => asked }),
    whyNoRounds: async () => why,
  });
  wiring.moved(ID);
  await wiring.tidy();
  return left[0]?.toRead;
};

/** Presses on an item the Board raised before it stopped doing so, as Asks does it: asked before it is recorded, then applied. */
const pressed = async (over: {
  deaf?: { ferret: string; byOwner: boolean } | undefined;
  choice?: string;
  /** Nobody can read what is sent. */
  stopped?: boolean;
  words?: string;
  effect?: string;
}) => {
  const { wiring, left, sent } = world(
    'deaf' in over ? { deaf: async () => over.deaf } : {},
    over.stopped === true ? [] : ['nova'],
  );
  const entry = `result:F1:${String(Date.parse(T(3)))}`;
  const effect = over.effect ?? 'choose';
  const answer = {
    answer: {
      effect,
      ...(effect === 'choose' ? { choice: over.choice ?? 'commit-it' } : {}),
      ...(over.words === undefined ? {} : { text: over.words }),
    },
    answerId: 'an-1',
    at: T(20),
    by: 'host',
  } as unknown as ApplyingAnswer;
  const said = await wiring.apply(entry, answer, false);
  if (said === 'applied') await wiring.apply(entry, answer, true);
  return {
    said,
    left,
    sent: sent.map(each => each.text),
    again: async (at: string) => await wiring.apply(at, answer, false),
  };
};

describe('"Commit it" on a result whose ferret does not run', () => {
  it('should reach a ferret that runs or is started for it, and leave nothing on the task', async () => {
    for (const over of [{}, { deaf: undefined }]) {
      const { said, left, sent } = await pressed(over);
      should(said).equal('applied');
      should(sent).have.length(1);
      should(left).be.empty();
    }
  });

  it('should stay and say what to do when nobody may start its ferret', async () => {
    const { said, left, sent } = await pressed({ deaf: { ferret: 'nova', byOwner: false }, stopped: true });
    should(said).deepEqual({
      refused:
        "Nova has stopped, so nobody commits this yet. Press Resume on Nova's page, then press Commit it here again.",
      kind: 'final',
    });
    should([sent, left]).eql([[], []]);
    const his = await pressed({ deaf: { ferret: 'nova', byOwner: true }, stopped: true });
    should((his.said as { refused: string }).refused).startWith('Nova has stopped (you stopped it), so nobody');
    // What needs no ferret is taken as ever.
    const leaves = await pressed({ deaf: { ferret: 'nova', byOwner: true }, stopped: true, choice: 'leave-it' });
    should([leaves.said, leaves.left]).eql(['applied', []]);
  });

  it('should stand on the task when no ferret could be asked after the press, and an item that came back before this rule is still answered', async () => {
    const { left, again } = await pressed({ stopped: true });
    should(left).have.length(1);
    should(left[0]?.toRead).startWith('You pressed "Commit it"');
    should(await again(`result:F1:${String(Date.parse(T(3)))}:an1`)).equal('applied');
  });

  it('should lose no words: they stand on the task when nobody could read them', async () => {
    const commit = await pressed({
      deaf: { ferret: 'nova', byOwner: false },
      stopped: true,
      words: 'With the old title.',
    });
    should(commit.said).equal('applied');
    should(commit.left[0]?.toRead).endWith('You wrote: With the old title.');
    const wrote = await pressed({ stopped: true, words: 'It is still wrong.', effect: 'reply' });
    should(wrote.left.map(each => each.toRead)).eql(['You wrote: It is still wrong.']);
  });
});

describe('the result of a tiny job', () => {
  it('should say why no loop could run when the owner asked for one, though the gate forgot it', async () => {
    should(await result(true, 'no-git')).equal('You asked for a loop. None could run: the folder has no git.');
    should(await result(true, 'one-runtime')).equal(
      'You asked for a loop. None could run: this computer has only one runtime.',
    );
  });

  it('should say only that it finished without a loop when he did not ask, when it is not known why, or when nobody decides that here', async () => {
    for (const [asked, why] of [
      [false, 'no-git'],
      [true, undefined],
      [undefined, 'no-git'],
    ] as const)
      should(await result(asked, why)).equal('Finished without a loop.');
  });
});

describe('the items of others that name a task', () => {
  it('should be the ones of these ferrets that were written since then, also one that was made before', async () => {
    const rows = [
      { id: 'A2', raiser: 'nova', at: T(2), state: 'open' },
      { id: 'A3', raiser: 'lumen', at: T(9), state: 'open' },
      { id: 'A4', raiser: 'sky', at: T(9), state: 'open' },
      { id: 'A5', at: T(9), state: 'open' },
      { id: 'A6', raiser: 'lumen', at: T(9), state: 'open' },
      { id: 'A7', raiser: 'lumen', at: T(9), state: 'open' },
      { id: 'A8', raiser: 'lumen', at: T(1), state: 'open' },
      { id: 'A9', raiser: 'lumen', at: T(1), state: 'open' },
    ];
    const asked: string[] = [];
    const scopes: string[] = [];
    const find = {
      // As Asks answers: under a ferret what it raised and what stands in its chat, and under a task nothing at all.
      find: async (query: { in: string }) => {
        scopes.push(query.in);
        return { rows: query.in.startsWith('ferret:') ? rows : [], nextCursor: null };
      },
      versions: async (id: string) => [{ at: T(1) }, { at: id === 'A8' ? T(7) : T(4) }],
      readAgenda: async (id: string) => {
        asked.push(id);
        return id === 'A7'
          ? undefined
          : {
              ...(['A8', 'A9'].includes(id) ? { previous: { etag: 'x', at: T(1) } } : {}),
              agenda: {
                ...{ title: 'Done', premise: '', whereWeAre: '', context: '' },
                links: { tasks: id === 'A6' ? ['F9'] : [ID] },
                rounds: [{ action: { type: 'got-it' }, after: 'x' }],
              },
            };
      },
    } as never;
    const items = await itemsNaming(find)(ID, ['nova', 'lumen'], T(5));
    should(items.map(item => [item.id, item.by, item.gotIt, item.written]).toSorted()).eql([
      ['A3', 'lumen', true, undefined],
      ['A8', 'lumen', true, T(7)],
    ]);
    should(asked.toSorted()).eql(['A2', 'A3', 'A6', 'A7', 'A8', 'A9']);
    should([...new Set(scopes)]).eql(['ferret:nova', 'ferret:lumen']);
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
