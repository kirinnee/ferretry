import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AgendaBoardContext, AgendaContextSession, AgendaFerretsContext } from '../../../../contract/index.ts';
import { itemFile } from '../../../../contract/testing/v2.ts';
import type { AskId } from '../../../../contract/v2/index.ts';
import { agendaContext } from '../../../../daemon/adapters/agenda-context.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * FERRETS WHOSE RECORD NAMES A FOLDER AND NO PROJECT, which is every ferret a start of today writes: the Board says which project the folder is,
 * and everything that asks "one project?" gets that one answer. A helper answers its root lead's project, and only when its own is the same.
 */
type Record_ = Partial<AgendaContextSession> & { readonly folder: string };
const BORN: Record<string, Record_> = {
  amber: { folder: '/work/shop' },
  birch: { folder: '/work/shop' },
  cedar: { folder: '/work/bakery' },
  dune: { folder: '/loose/one' },
  elm: { folder: '/loose/two' },
  // Below amber: in its project, in a scratch folder (the Board gives that its lead's), below that one, and in the checkout of ANOTHER project.
  holly: { folder: '/work/shop', parent: 'amber' },
  ivy: { folder: '/tmp/try', parent: 'amber' },
  juniper: { folder: '/tmp/try', parent: 'ivy' },
  kale: { folder: '/work/bakery', parent: 'amber' },
  lime: { folder: '/work/bakery', parent: 'kale' },
  // A chain nobody can read to its end, and one that never ends.
  moss: { folder: '/work/shop', parent: 'nobody' },
  nettle: { folder: '/work/shop', parent: 'olive' },
  olive: { folder: '/work/shop', parent: 'nettle' },
  // A record that does name its project, against its folder; and one that was written while its folder was none.
  pine: { folder: '/work/bakery', projectId: 'shop' },
  quince: { folder: '/work/shop', projectId: 'unfiled' },
  // Ended for good.
  rowan: { folder: '/work/shop', ended: true },
  sage: { folder: '/loose/three', ended: true },
  thyme: { folder: '/work/bakery', ended: true },
  // The Warden started this one in the folder of a project, and it started one of its own.
  watcher: { folder: '/work/shop', origin: 'warden' },
  wren: { folder: '/work/shop', parent: 'watcher' },
  // Its folder is made a project later.
  umber: { folder: '/work/yard' },
  viola: { folder: '/work/yard' },
};
let projects: Record<string, string> = {};
/** As the Board answers: the folder's project, for a scratch folder that of the ferret above, else the board of work outside every project. */
const byFolder = async (ferret: string): Promise<string> => {
  const born = BORN[ferret];
  if (born === undefined) return 'unfiled';
  if (born.folder.startsWith('/tmp/') && born.parent !== undefined) return await byFolder(born.parent);
  return projects[born.folder] ?? 'unfiled';
};
const ferrets: AgendaFerretsContext = {
  has: async id => id in BORN,
  leadOf: async id => BORN[id]?.parent,
  addressOf: async id => id,
  get: async id => {
    const born = BORN[id];
    if (born === undefined) return undefined;
    const { folder: _folder, ...record } = born;
    return { id, mode: 'interactive', updatedAt: '2026-12-30T00:00:00.000Z', ...record };
  },
  all: async () => Object.keys(BORN),
};
type Board = Partial<AgendaBoardContext> | 'unavailable';
let board: Board;
let now = Date.parse('2026-12-30T09:00:00.000Z');

let rig: AsksRig;
let topics: TopicsService;
/** A daemon's own wiring of the topics to the two halves of the context. */
const daemonTopics = (): TopicsService => {
  const context = agendaContext(key => (key === 'ferrets' ? ferrets : board) as never);
  return new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: {
      now: () => {
        now += 10;
        return new Date(now).toISOString();
      },
    },
    publish: { changed: () => undefined },
    activity: () => 'unavailable',
    nameOf: async ferret => ferret,
    isHelper: async ferret => BORN[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => await context.reach.mayTouch(lead, ferret),
    projectOf: async ferret => await context.projectOf(ferret),
    ferretFacts: async ferret => await context.facts?.(ferret),
  });
};
beforeAll(async () => {
  rig = await asksRig();
});
afterAll(async () => await rig.dispose());
beforeEach(() => {
  projects = { '/work/shop': 'shop', '/work/bakery': 'bakery' };
  board = { focusOf: async () => null, projectOf: byFolder };
  topics = daemonTopics();
});

let seq = 0;
const by = (ferret: string) => {
  seq += 1;
  return { requestId: `by-folder-${seq}`, by: ferret } as never;
};
const topicOf = async (ferret: string, title: string): Promise<AskId> =>
  (
    await topics.createTopic(
      'asks',
      { topic: { title, premise: 'What it is about.', context: '', tabs: [] }, urgency: 1 } as never,
      by(ferret),
      undefined,
      { near: false },
    )
  ).id;
const itemOn = async (ferret: string, topic: string, title: string): Promise<AskId> =>
  (
    await topics.createItem(
      'asks',
      {
        item: itemFile({
          topic,
          title,
          type: 'choice',
          about: 'You asked for a small thing.',
          where: 'Not begun.',
          need: 'Say yes or no.',
          tabs: 'not-needed',
          options: [{ label: 'Build it' }, { label: 'No' }],
          recommended: 'Build it',
          why: 'Small.',
          after: 'Build it: I add it. No: nothing changes.',
        }),
      } as never,
      by(ferret),
      { near: false },
    )
  ).id;
const said = async (act: Promise<unknown>): Promise<string> =>
  await act.then(
    () => 'done',
    (error: Error) => error.message,
  );

describe('the project of a ferret whose record names only its folder', () => {
  const known = async (ferret: string): Promise<readonly [string | undefined, string | undefined]> => {
    const context = agendaContext(key => (key === 'ferrets' ? ferrets : board) as never);
    return [await context.projectOf(ferret), (await context.facts?.(ferret))?.project];
  };

  test.each([
    ['a lead: the project its folder is', 'amber', 'shop'],
    ['a lead that has ended: the same', 'rowan', 'shop'],
    ['a lead outside every project: none', 'dune', undefined],
    ['a helper in the project of its lead', 'holly', 'shop'],
    ['a helper in a scratch folder', 'ivy', 'shop'],
    ['a helper of a helper', 'juniper', 'shop'],
    ['a helper its lead started in another project’s checkout: none', 'kale', undefined],
    ['the helper of that one: none', 'lime', undefined],
    ['a helper whose chain cannot be read: none', 'moss', undefined],
    ['a chain that never ends: none', 'nettle', undefined],
    ['a record that names a project keeps it, whatever its folder is', 'pine', 'shop'],
    ['a record that says "in none" is looked up by its folder', 'quince', 'shop'],
    ['a ferret the Warden started: none', 'watcher', undefined],
    ['a helper of that one: none', 'wren', undefined],
    ['a ferret nobody knows: none', 'nobody', undefined],
  ])('%s', async (_what, ferret, project) => {
    expect(await known(ferret)).toEqual([project, project]);
  });

  test.each([
    ['is off', 'unavailable' as const],
    ['has no such answer', { focusOf: async () => null }],
    ['cannot answer', { projectOf: async () => Promise.reject(new Error('busy')) }],
  ])('a Board that %s: none, and the rest of what is known of the ferret stays', async (_what, off) => {
    board = off;
    expect(await known('amber')).toEqual([undefined, undefined]);
    expect(await known('pine')).toEqual(['shop', 'shop']);
    expect(await agendaContext(key => (key === 'ferrets' ? ferrets : board) as never).facts?.('rowan')).toEqual({
      ended: true,
    });
  });
});

/** What a ferret reads when its item may not stand on a topic: either sentence. */
const NOT_ITS_TOPIC =
  /neither the owner nor the lead of|is no topic of a ferret of your project|you work in no project this machine knows of/u;

describe('what needs one project, for ferrets whose record names only a folder', () => {
  test('an item goes on the topic of a ferret of the same folder, and the line of others names that topic', async () => {
    const shop = await topicOf('amber', 'Second shop');
    expect(await said(itemOn('birch', shop, 'Awning for the front'))).toBe('done');
    expect((await topics.ownTopics('birch'))?.others?.topics.map(each => each.title)).toContain('Second shop');
  });

  test('refused, and not told of: another folder, two loose folders, a helper put into the other project’s checkout, a silent Board', async () => {
    const flour = await topicOf('cedar', 'Flour');
    const loose = await topicOf('dune', 'Loose ends');
    for (const [ferret, topic] of [
      ['amber', flour],
      ['kale', flour],
      ['lime', flour],
      ['elm', loose],
      ['moss', await topicOf('amber', 'Shelves')],
    ] as const) {
      expect([ferret, await said(itemOn(ferret, topic, `Of ${ferret}`))]).toEqual([
        ferret,
        expect.stringMatching(NOT_ITS_TOPIC),
      ]);
      expect(JSON.stringify((await topics.ownTopics(ferret))?.others ?? {})).not.toContain(
        topic === flour ? 'Flour' : topic === loose ? 'Loose ends' : 'Shelves',
      );
    }
    board = 'unavailable';
    topics = daemonTopics();
    const lamps = await topicOf('amber', 'Lamps');
    expect(await said(itemOn('birch', lamps, 'Which lamp'))).toMatch(NOT_ITS_TOPIC);
    expect((await topics.ownTopics('birch'))?.others).toEqual({ count: 0, topics: [] });
  });

  test('a folder that is made a project counts at once, with no restart, and one that is no project any more within a minute', async () => {
    const yard = await topicOf('umber', 'Yard gate');
    expect(await said(itemOn('viola', yard, 'Its colour'))).toMatch(NOT_ITS_TOPIC);
    projects = { ...projects, '/work/yard': 'yard' };
    expect(await said(itemOn('viola', yard, 'Its colour'))).toBe('done');
    projects = { '/work/shop': 'shop' };
    now += 61_000;
    expect(await said(itemOn('viola', yard, 'Its lock'))).toMatch(NOT_ITS_TOPIC);
  });

  test('a lead joins its own item with its helper’s; not with that of a helper in another project’s checkout', async () => {
    const shelves = await topicOf('amber', 'Shelves of the shop');
    const mine = await itemOn('amber', shelves, 'Which shelf');
    const put = async (ferret: string, title: string): Promise<AskId> => {
      const id = await itemOn('amber', shelves, title);
      // An item of the helper itself (its plan, say), which no command of a helper makes.
      await rig.store().commit({
        request: { caller: 'test', requestId: `of-${id}`, digest: 'd', result: '{}' },
        statements: [
          {
            sql: 'UPDATE asks SET from_ferret = ?, raiser = ? WHERE id = ?',
            params: [ferret, ferret, Number(id.slice(1))],
          },
        ],
        changes: [],
      });
      return id;
    };
    const join = async (from: AskId) => await said(topics.joinItems('amber', mine, { from: [from], why: 'one shelf' }));
    expect(await join(await put('holly', 'Shelf of holly'))).toBe('done');
    expect(await join(await put('ivy', 'Shelf of ivy'))).toBe('done');
    expect(await join(await put('kale', 'Shelf of kale'))).toContain('not known to be in one project');
  });

  test('what an ended lead left: a lead of the same folder closes and joins it; one of another folder, or of none, does not', async () => {
    const close = async (ferret: string, topic: AskId) =>
      await said(topics.closeTopic(ferret, topic, 'nobody leads it'));
    const left = await topicOf('rowan', 'Old sign');
    expect(await close('cedar', left)).toContain('in another project');
    expect(await close('dune', left)).toContain('in another project');
    expect(await close('kale', left)).toContain('for a lead');
    expect(await close('watcher', left)).toContain('in another project');
    expect(await said(topics.deleteTopic('watcher', left, 'nobody leads it'))).toContain('in another project');
    expect(await close('birch', left)).toBe('done');
    const loose = await topicOf('sage', 'Loose sign');
    for (const ferret of ['elm', 'birch']) expect(await close(ferret, loose)).toContain('outside any project');

    const sign = await topicOf('birch', 'New sign');
    const old = await topicOf('rowan', 'Sign over the door');
    const flour = await topicOf('thyme', 'Sign of the bakery');
    const join = async (from: AskId) => await said(topics.joinTopics('birch', sign, { from: [from], why: 'one sign' }));
    expect(await join(flour)).toContain('in another project');
    expect(await join(old)).toBe('done');
  });
});
