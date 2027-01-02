/**
 * WHO HEARS OF TWO JOINED ITEMS. Only the ferret that KEEPS the item (the target that stays open; in a tie, the one that is not tied away) hears
 * that they go together. The other one is told only where its own question ENDS by it, and then what it needs to write its own answer: where to
 * write. An Undo reaches only the ferret whose item comes back on its own. Where a line is news, it goes to the ONE hearer of the ferret the item
 * belongs to (the person above a helper). On a real `asks.sqlite`, made-up names.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { AskId, ItemDocument } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

interface Facts {
  readonly ended: boolean;
  readonly project: string;
  readonly parent?: string;
  readonly mode?: 'auto' | 'interactive';
}
interface Told {
  readonly ferret: string;
  readonly text: string;
  readonly sendId: string;
}

const person = (): Facts => ({ ended: false, project: 'garden', mode: 'interactive' });
const helperOf = (parent: string): Facts => ({ ended: false, project: 'garden', parent });
/** Two people's own ferrets (ada, bo), a helper of ada (cy), and a chain of two automatic ferrets with no person above them (eve under fay). */
const FERRETS: Record<string, Facts> = {
  ada: person(),
  bo: person(),
  cy: helperOf('ada'),
  fay: { ended: false, project: 'garden' },
  eve: helperOf('fay'),
};

let rig: AsksRig;
/** While true, a line to a ferret cannot be sent. */
let failTell = false;
let topics: TopicsService;
let tick = 0;
let told: Told[] = [];
const clock = { now: () => new Date(Date.UTC(2026, 11, 27, 9, 0, 0) + tick * 1000).toISOString() };
const count = (ferret: string): number => told.filter(line => line.ferret === ferret).length;
const counts = () => Object.fromEntries(Object.keys(FERRETS).map(ferret => [ferret, count(ferret)]));
const textsOf = (ferret: string): string[] => told.filter(line => line.ferret === ferret).map(line => line.text);

beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: (() => 'unavailable') as never,
    isHelper: async ferret => FERRETS[ferret]?.parent !== undefined,
    isLeadOf: async (lead, ferret) => FERRETS[ferret]?.parent === lead,
    nameOf: async ferret => `Name-${ferret}`,
    projectOf: async ferret => FERRETS[ferret]?.project,
    ferretFacts: async ferret => FERRETS[ferret],
    tell: async (ferret, text, sendId) => {
      if (failTell) throw new Error('the message could not be sent');
      told.push({ ferret, text, sendId });
    },
  });
});
beforeEach(() => {
  told = [];
  failTell = false;
});
afterAll(async () => await rig.dispose());
// A ferret may have only so many open items at once: those of a test that is over make room.
afterEach(async () => {
  await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [{ sql: "UPDATE asks SET state = 'dismissed' WHERE kind = 'agenda' AND state = 'open'", params: [] }],
    changes: [],
  });
});

const meta = (by = 'host') => ({ requestId: crypto.randomUUID(), by });
const signs = () => `n${crypto.randomUUID().slice(0, 8)}`;
const topicOf = async (by: string): Promise<AskId> => {
  tick += 1;
  const topic = { title: `Subject ${signs()}`, premise: `About ${signs()}`, tabs: [] };
  return (await topics.createTopic('asks', { topic }, meta(by), undefined, { near: false })).id;
};
const choice: Partial<ItemDocument> = {
  type: 'choice',
  now: 'Two ways stand open.\n\nPick the one you want.',
  options: [{ label: 'North' }, { label: 'South', detail: 'It is slower.' }],
  recommended: 'North',
  why: 'It is nearer.',
};
const gotIt: Partial<ItemDocument> = { type: 'got-it', now: 'The report is ready.' };
/** An item that waits for the owner. */
const waiting = (by: string): Promise<AskId> => item(by, choice);
const item = async (by: string, shape: Partial<ItemDocument>): Promise<AskId> => {
  tick += 1;
  const made = await topics.createItem(
    'asks',
    {
      item: {
        topic: await topicOf(by),
        title: `Item ${signs()}`,
        overview: [{ label: 'Context', text: `Why: ${signs()}` }],
        tabs: 'not-needed',
        after: 'Then it goes on.',
        links: { tasks: ['F12'], artifacts: [] },
        ...shape,
      } as ItemDocument,
    },
    meta(by),
    { near: false },
  );
  return made.id;
};
/** An item that is answered already, so that a join closes it. */
const answered = async (by: string): Promise<AskId> => {
  const id = await item(by, gotIt);
  tick += 1;
  const read = await topics.readAgenda(id, { existing: false });
  await topics.answerAgenda(
    'asks',
    id,
    { etag: (read as { etag: string }).etag, reply: { type: 'got-it' } } as never,
    meta('device:phone'),
  );
  return id;
};
const join = async (into: AskId, from: AskId, by = 'host') => {
  tick += 1;
  return await topics.joinItems(by, into, { from: [from], why: 'the same subject' });
};
const undo = async (id: AskId, by = 'host') => {
  tick += 1;
  return await topics.unjoinItem(by, id);
};

describe('two items of two ferrets go together, and neither closes (a tie)', () => {
  test('only the ferret that keeps the item hears of it, and the other one hears nothing', async () => {
    const [mine, theirs] = [await waiting('ada'), await waiting('bo')];
    expect(await join(mine, theirs)).toMatchObject({ open: [theirs] });
    expect(counts()).toEqual({ ada: 1, bo: 0, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('ada')).toEqual([
      `^${theirs} and ^${mine} go together now (the owner: the same subject). ^${theirs} stays as it is.`,
    ]);
    expect(told[0]?.sendId).toStartWith(`beside:${theirs.slice(1)}:`);
  });

  test('the keeper is a helper: the person above it hears, and the helper hears nothing', async () => {
    await join(await waiting('cy'), await waiting('bo'));
    expect(counts()).toEqual({ ada: 1, bo: 0, cy: 0, eve: 0, fay: 0 });
  });

  test('a chain of automatic ferrets with no person in it: the nearest lead of the keeper hears', async () => {
    await join(await waiting('eve'), await waiting('bo'));
    expect(counts()).toEqual({ ada: 0, bo: 0, cy: 0, eve: 0, fay: 1 });
  });

  test('both items of one ferret: one line, as before', async () => {
    await join(await waiting('bo'), await waiting('bo'));
    expect(counts()).toEqual({ ada: 0, bo: 1, cy: 0, eve: 0, fay: 0 });
  });

  test('taken back: only the ferret whose item stands on its own again hears of it', async () => {
    const [mine, theirs] = [await waiting('ada'), await waiting('bo')];
    await join(mine, theirs);
    told = [];
    await undo(theirs);
    expect(counts()).toEqual({ ada: 0, bo: 1, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('bo')).toEqual([`^${theirs} stands on its own again: the join with ^${mine} was taken back.`]);
  });
});

describe('an answered item of one ferret goes into the item of another, and it closes', () => {
  test('the one that keeps the item hears that it gained a tab; the other is told where to write, and that is all of it', async () => {
    const [keeps, goes] = [await waiting('ada'), await answered('bo')];
    expect(await join(keeps, goes)).toMatchObject({ joined: [goes] });
    expect(counts()).toEqual({ ada: 1, bo: 1, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('bo')).toEqual([
      `^${goes} was joined into ^${keeps} by the owner: the same subject. Write there from now on.`,
    ]);
    expect(textsOf('ada')).toEqual([
      `^${goes} was joined into your ^${keeps} by the owner: the same subject. Its words stand in a tab: read ^${keeps} again before you write it.`,
    ]);
  });

  test('a helper’s item goes away: the helper is told where to write, and the ferret that keeps the other item hears of it', async () => {
    const [keeps, goes] = [await waiting('bo'), await answered('cy')];
    await join(keeps, goes);
    expect(counts()).toEqual({ ada: 0, bo: 1, cy: 1, eve: 0, fay: 0 });
    expect(textsOf('cy')[0]).toEndWith('Write there from now on.');
  });

  test('the kept item is a helper’s and its person is the one whose item went away: one line, the one that tells where to write', async () => {
    const [keeps, goes] = [await waiting('cy'), await answered('ada')];
    await join(keeps, goes);
    expect(counts()).toEqual({ ada: 1, bo: 0, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('ada')[0]).toEndWith('Write there from now on.');
  });

  test('both items of one ferret: one line, where to write', async () => {
    const [keeps, goes] = [await waiting('bo'), await answered('bo')];
    await join(keeps, goes);
    expect(counts()).toEqual({ ada: 0, bo: 1, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('bo')[0]).toEndWith('Write there from now on.');
  });

  test('a helper’s item that went away and comes back: the person above it hears of it, and the keeper hears nothing', async () => {
    const [keeps, goes] = [await waiting('bo'), await answered('cy')];
    await join(keeps, goes);
    told = [];
    await undo(goes);
    expect(counts()).toEqual({ ada: 1, bo: 0, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('ada')).toEqual([`^${goes} stands on its own again: the join with ^${keeps} was taken back.`]);
  });

  test('the owner writes on the old number: the ferret whose item it was hears once where it went, unless it is the one the words went to', async () => {
    const [keeps, goes] = [await waiting('ada'), await answered('bo')];
    await join(keeps, goes);
    told = [];
    tick += 1;
    await topics.addWords('asks', goes, `one more thing ${signs()}`, meta('device:phone'));
    expect(counts()).toEqual({ ada: 0, bo: 1, cy: 0, eve: 0, fay: 0 });
    expect(textsOf('bo')[0]).toStartWith(
      `The owner wrote on ^${goes}, which was joined into ^${keeps}: it stands there`,
    );
    const [mine, theirs] = [await waiting('ada'), await answered('cy')];
    await join(mine, theirs);
    told = [];
    tick += 1;
    await topics.addWords('asks', theirs, `one more thing ${signs()}`, meta('device:phone'));
    expect(told).toEqual([]);
  });
});

describe('a line that cannot be sent', () => {
  test('never undoes what was done: the item is closed by its lead all the same, and nobody was told', async () => {
    const mine = await waiting('cy');
    failTell = true;
    expect(await topics.closeItem('ada', mine, { why: 'not needed' })).toBeDefined();
    expect(told).toEqual([]);
    expect((await rig.store().ask(Number(mine.slice(1))))?.state).not.toBe('open');
  });
});
