/**
 * A LEAD FERRET TIDIES ITS TOPICS BY ITSELF (the owner, 2026-12-29): it closes, opens and deletes the topics it leads and those of the ferrets
 * below it, with a reason, and the owner reads one line of it with an Undo that stays 30 days. On a real `asks.sqlite`; made-up names only.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { AgendaCreate, AskId } from '../../../../contract/v2/index.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

let rig: AsksRig;
let topics: TopicsService;
let tick = 0;
const clock = {
  now: () =>
    `2026-12-29T09:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}.000Z`,
};
/** Zeus leads Hera; Pip is a helper of Zeus; Mira is another lead altogether. */
const NAMES: Record<string, string> = {
  zeus: 'Zeus',
  hera: 'Hera',
  mira: 'Mira',
  pip: 'Pip',
  nora: 'Nora',
  ghost: 'Ghost',
  ghost2: 'Ghost Two',
};
/** What the record says: Ghost ended for good with no one above; Ghost Two too, but Zeus above it lives. Nora and Zeus lead in the garden, Mira in the orchard. */
const FACTS: Record<string, { ended: boolean; project?: string; parent?: string }> = {
  zeus: { ended: false, project: 'garden' },
  nora: { ended: false, project: 'garden' },
  mira: { ended: false, project: 'orchard' },
  ghost: { ended: true, project: 'garden' },
  ghost2: { ended: true, project: 'garden', parent: 'zeus' },
  ghost3: { ended: true, project: 'unfiled' },
  wanderer: { ended: false, project: 'unfiled' },
};
beforeAll(async () => {
  rig = await asksRig();
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock,
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
    isHelper: async ferret => ferret === 'pip' || ferret === 'hera',
    isLeadOf: async (lead, ferret) => lead === 'zeus' && (ferret === 'hera' || ferret === 'pip' || ferret === 'ghost2'),
    nameOf: async ferret => NAMES[ferret],
    ferretFacts: async ferret => FACTS[ferret],
  });
});
afterAll(async () => await rig.dispose());

const meta = (by = 'host') => ({ requestId: crypto.randomUUID(), by });
/**
 * A topic of its own signs each time, led by `by`: a ferret's create is refused when an open topic is NEAR (shares words), so no word is
 * ever shared between two topics here, and a title's bare numbers are no words to the near check, so every sign carries letters.
 */
const sign = (): string => `n${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`;
const made = async (by: string): Promise<{ id: AskId }> => {
  tick += 1;
  const own = `${sign()} ${sign()} ${sign()}`;
  return await topics.createTopic('asks', { topic: { title: own, premise: `About ${own}`, tabs: [] } }, meta(by));
};
const agenda = (on: AskId): AgendaCreate => ({
  agenda: {
    title: `${sign()} ${sign()}`,
    topic: on,
    premise: `Why now: ${sign()}`,
    context: '',
    whereWeAre: 'Nothing yet.',
    rounds: [{ action: { type: 'got-it' }, after: 'Then.' }],
    links: { tasks: [], artifacts: [] },
  },
  urgency: 1,
});
/** An item that asks the owner something (a choice): a ferret's own item must ask, a plain got-it is refused. */
const asking = (on: AskId): AgendaCreate => {
  const base = agenda(on);
  return {
    ...base,
    agenda: {
      ...base.agenda,
      rounds: [
        {
          action: {
            type: 'choice',
            options: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
            recommended: 'a',
            why: 'Because.',
          },
          after: 'Then.',
        },
      ],
    },
  };
};
/**
 * An open item of `by` that stands on `target`: today a ferret writes items only on a topic it leads, so the item is written on a topic of its own
 * and then put on the target in the store (what the part that lets a ferret raise an item on another ferret's topic leaves behind).
 */
const placed = async (target: AskId, by: string): Promise<{ id: AskId }> => {
  const own = await made(by);
  const item = await topics.createAgenda('asks', asking(own.id), meta(by));
  await rig.store().commit({
    request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
    statements: [
      { sql: 'UPDATE ask_objects SET topic_id = ? WHERE ask_id = ?', params: [numberOf(target), numberOf(item.id)] },
    ],
    changes: [],
  });
  return item;
};
const numberOf = (id: AskId): number => Number(id.slice(1));
const stateOf = async (id: AskId): Promise<string> => (await rig.store().ask(Number(id.slice(1))))?.state ?? 'gone';
const refusal = async (promise: Promise<unknown>): Promise<string> => {
  const error: unknown = await promise.then(
    () => undefined,
    failure => failure,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};
const lines = async () => (await topics.tidyLines({})).lines;

describe('a lead ferret closes and opens its own topics', () => {
  test('it closes its own with a reason, the owner reads one line with an Undo, and an open takes it back', async () => {
    const topic = await made('zeus');
    tick += 1;
    expect(await topics.closeTopic('zeus', topic.id, 'all done')).toEqual({ closed: true });
    expect(await stateOf(topic.id)).toBe('archived');
    const line = (await lines()).find(each => each.ask === topic.id);
    expect(line).toMatchObject({ kind: 'closed', what: 'topic', byName: 'Zeus', why: 'all done', live: true });
    tick += 1;
    expect(await topics.openTopic('zeus', topic.id)).toEqual({ opened: true });
    expect(await stateOf(topic.id)).toBe('open');
    // The version moved: the fact of the first close ends by itself, so the line is gone.
    expect((await lines()).some(each => each.ask === topic.id)).toBe(false);
  });

  test('a lead above may close the topic of the ferret below it; every other ferret is refused, by name', async () => {
    const below = await made('zeus');
    tick += 1;
    // Hera is a helper of Zeus: she asks her lead.
    expect(await refusal(topics.closeTopic('hera', below.id, 'x'))).toContain('ask your lead');
    // Mira is another lead: the sentence says whom to write to.
    expect(await refusal(topics.closeTopic('mira', below.id, 'x'))).toContain('write to Zeus');
    expect(await stateOf(below.id)).toBe('open');
    const heras = await topics.createTopic(
      'asks',
      { topic: { title: `${sign()} ${sign()} ${sign()}`, premise: `Hera ${sign()}`, tabs: [] } },
      meta('hera'),
    );
    tick += 1;
    expect(await topics.closeTopic('zeus', heras.id, 'finished below me')).toEqual({ closed: true });
  });

  test('a ferret always says why, a topic nobody leads is the owner’s, and the standing topic is never a ferret’s', async () => {
    const topic = await made('zeus');
    expect(await refusal(topics.closeTopic('zeus', topic.id, undefined))).toContain('--why');
    expect(await refusal(topics.closeTopic('zeus', topic.id, '   '))).toContain('--why');
    const owners = await made('host');
    expect(await refusal(topics.closeTopic('zeus', owners.id, 'x'))).toContain('owner');
    const standing = await made('zeus');
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [
        {
          sql: 'UPDATE asks SET raise_key = ? WHERE id = ?',
          params: ['standing:board.approvals:demo', Number(standing.id.slice(1))],
        },
      ],
      changes: [],
    });
    expect(await refusal(topics.closeTopic('zeus', standing.id, 'x'))).toContain('standing topic');
    expect(await refusal(topics.deleteTopic('zeus', standing.id, 'x'))).toContain('standing topic');
    // The owner is not held by any of this.
    expect(await topics.closeTopic('host', standing.id, undefined)).toEqual({ closed: true });
  });

  test('what the owner closed, only the owner opens; what the ferret closed itself it may open again', async () => {
    const topic = await made('zeus');
    tick += 1;
    await topics.closeTopic('host', topic.id, 'enough');
    expect(await refusal(topics.openTopic('zeus', topic.id))).toContain('only the owner');
    expect(await topics.openTopic('host', topic.id)).toEqual({ opened: true });
  });
});

describe('what a lead that ENDED FOR GOOD left', () => {
  test('any lead of the same project may tidy it; another project’s, and a living lead’s topic, may not', async () => {
    const left = await made('ghost');
    tick += 1;
    expect(await refusal(topics.closeTopic('mira', left.id, 'x'))).toContain('another project');
    expect(await topics.closeTopic('nora', left.id, 'nobody leads it any more')).toEqual({ closed: true });
    const living = await made('zeus');
    expect(await refusal(topics.closeTopic('nora', living.id, 'x'))).toContain('write to Zeus');
  });

  test('a living ferret above the ended lead is asked first; that ferret may', async () => {
    const left = await made('ghost2');
    tick += 1;
    expect(await refusal(topics.closeTopic('nora', left.id, 'x'))).toContain('ask Zeus');
    expect(await stateOf(left.id)).toBe('open');
    expect(await topics.closeTopic('zeus', left.id, 'it was below me')).toEqual({ closed: true });
  });

  test('Unfiled is no project: a lead on it may not tidy what an ended lead on it left', async () => {
    const left = await made('ghost3');
    tick += 1;
    expect(await refusal(topics.closeTopic('wanderer', left.id, 'x'))).toContain('outside any project');
    expect(await stateOf(left.id)).toBe('open');
  });

  test('a lead that cannot be read is living: nobody else tidies its topic', async () => {
    const unknown = await made('stranger');
    expect(await refusal(topics.closeTopic('nora', unknown.id, 'x'))).toContain('another lead');
  });
});

describe('what the owner did himself, only the owner takes back', () => {
  test('a ferret does not delete a topic the owner closed: the delete would end his close and let it open the topic', async () => {
    const topic = await made('zeus');
    tick += 1;
    await topics.closeTopic('host', topic.id, 'enough');
    expect(await refusal(topics.deleteTopic('zeus', topic.id, 'tidy'))).toContain('only the owner');
    expect(await refusal(topics.openTopic('zeus', topic.id))).toContain('only the owner');
    expect(await stateOf(topic.id)).toBe('archived');
  });

  test('a delete of the owner’s own is not opened by a ferret, a delete of a ferret’s is opened by its lead', async () => {
    const mine = await made('zeus');
    tick += 1;
    await topics.deleteTopic('host', mine.id, 'my own clean-up');
    expect(await refusal(topics.openTopic('zeus', mine.id))).toContain('only the owner');
    expect(await topics.openTopic('host', mine.id)).toEqual({ opened: true });
    const heras = await made('hera');
    tick += 1;
    await topics.deleteTopic('hera', heras.id, 'x').catch(() => undefined);
    // Hera is a helper and may not delete: her lead Zeus does it, and may bring it back.
    expect(await topics.deleteTopic('zeus', heras.id, 'it was below me')).toEqual({ deleted: true });
    expect(await topics.openTopic('zeus', heras.id)).toEqual({ opened: true });
  });
});

describe('work that only moves never brings back a topic that was closed or deleted', () => {
  test('a task that runs on it, touched or looked at again, leaves a closed or deleted topic as it is', async () => {
    const busyTopics = new TopicsService({
      store: rig.store(),
      asks: rig.service(),
      clock,
      publish: { changed: () => undefined },
      // One task runs on every topic: a topic that merely HAS work is brought back, a closed one must not be.
      activity: ((key: string) =>
        key === 'board' ? { runningOn: async () => 1 } : { active: async () => [] }) as never,
      isHelper: async () => false,
      isLeadOf: async () => false,
      nameOf: async ferret => NAMES[ferret],
    });
    const closed = await made('zeus');
    const deleted = await made('zeus');
    tick += 1;
    await topics.closeTopic('zeus', closed.id, 'all done');
    await topics.deleteTopic('zeus', deleted.id, 'a wrong start');
    for (const topic of [closed, deleted]) {
      await busyTopics.touch(topic.id);
      expect(await stateOf(topic.id), `${topic.id} stays put`).toBe('archived');
    }
  });
});

describe('what still waits for the owner on a closed or deleted topic', () => {
  test('an open item of the lead stands in the owner’s list, reads with its topic, and an answer goes through', async () => {
    const choice = (on: AskId): AgendaCreate => ({
      ...agenda(on),
      agenda: {
        ...agenda(on).agenda,
        rounds: [
          {
            action: {
              type: 'choice',
              options: [
                { id: 'a', label: 'A' },
                { id: 'b', label: 'B' },
              ],
              recommended: 'a',
              why: 'Because.',
            },
            after: 'Then.',
          },
        ],
      },
    });
    const closed = await made('zeus');
    const deleted = await made('zeus');
    const itemOfClosed = (await topics.createAgenda('asks', choice(closed.id), meta('zeus'))).id;
    const itemOfDeleted = (await topics.createAgenda('asks', choice(deleted.id), meta('zeus'))).id;
    tick += 1;
    await topics.closeTopic('zeus', closed.id, 'all done');
    await topics.deleteTopic('zeus', deleted.id, 'a wrong start');
    const listed = await rig.service().find('host', { type: ['agenda'], state: ['open'] });
    for (const [topic, item] of [
      [closed, itemOfClosed],
      [deleted, itemOfDeleted],
    ] as const) {
      expect(await stateOf(item), `${item} stays open`).toBe('open');
      expect(
        listed.rows.some(row => row.id === item),
        `${item} is in the owner's list`,
      ).toBe(true);
      const read = await topics.readAgenda(item, { existing: false });
      expect(read?.agenda.topic, `${item} names its topic`).toBe(topic.id);
      await topics.answerAgenda(
        'asks',
        item,
        { etag: read?.etag, reply: { type: 'choice', choice: 'a' } } as never,
        meta('device:phone'),
      );
      expect(['answered', 'open'], `${item} took the answer`).toContain(await stateOf(item));
    }
  });
});

describe('an open item of another ferret is not put away by a lead', () => {
  test('a close and a delete are refused by name while another ferret’s item is open, and the owner may', async () => {
    const topic = await made('zeus');
    const theirs = await placed(topic.id, 'mira');
    tick += 1;
    const closing = await refusal(topics.closeTopic('zeus', topic.id, 'done'));
    expect(closing).toContain('holds an open question of Mira');
    expect(closing).toContain(`^${theirs.id}`);
    expect(closing).toContain('join the topic into another');
    expect(await refusal(topics.deleteTopic('zeus', topic.id, 'done'))).toContain('holds an open question of Mira');
    expect(await stateOf(topic.id)).toBe('open');
    expect(await topics.closeTopic('host', topic.id, undefined)).toEqual({ closed: true });
    expect(await stateOf(topic.id)).toBe('archived');
  });

  test('its own item, an item of a ferret below it and one nobody’s ferret made are no other ferret’s', async () => {
    const topic = await made('zeus');
    await placed(topic.id, 'zeus');
    await placed(topic.id, 'hera');
    await placed(topic.id, 'host');
    tick += 1;
    expect(await topics.closeTopic('zeus', topic.id, 'all of it is ours')).toEqual({ closed: true });
  });

  test('the topic of a lead that ended: an open question on it keeps it open for another lead, whoever asked', async () => {
    const left = await made('ghost');
    await placed(left.id, 'ghost');
    tick += 1;
    const said = await refusal(topics.closeTopic('nora', left.id, 'its lead has gone'));
    expect(said).toContain('holds an open question of Ghost, who has ended');
    expect(said).toContain('the owner answers it first');
    expect(await refusal(topics.deleteTopic('nora', left.id, 'its lead has gone'))).toContain('Ghost, who has ended');
    expect(await stateOf(left.id)).toBe('open');
    // A third ferret that ended with a living lead above it: that lead is asked.
    const other = await made('ghost');
    await placed(other.id, 'ghost2');
    tick += 1;
    expect(await refusal(topics.closeTopic('nora', other.id, 'x'))).toContain(
      'an open question of Ghost Two, who has ended',
    );
    expect(await refusal(topics.closeTopic('nora', other.id, 'x'))).toContain('ask Zeus, who is above it');
    // One that ended with nobody above it: the owner answers it first.
    const stranger = await made('ghost');
    await placed(stranger.id, 'ghost3');
    tick += 1;
    expect(await refusal(topics.closeTopic('nora', stranger.id, 'x'))).toContain('the owner answers it first');
    // A living third ferret is written to.
    const third = await made('ghost');
    await placed(third.id, 'mira');
    tick += 1;
    expect(await refusal(topics.closeTopic('nora', third.id, 'x'))).toContain('write to Mira');
  });

  test('a question that comes in the same moment turns a close and a delete into a refusal by name', async () => {
    for (const act of ['close', 'delete'] as const) {
      const topic = await made('zeus');
      tick += 1;
      const inner = rig.store();
      let armed = true;
      const racing = new TopicsService({
        store: new Proxy(inner, {
          get: (target, key) =>
            key === 'commit'
              ? async (mutation: Parameters<typeof inner.commit>[0]) => {
                  if (armed) {
                    armed = false;
                    await placed(topic.id, 'mira');
                  }
                  return await target.commit(mutation);
                }
              : Reflect.get(target, key),
        }),
        asks: rig.service(),
        clock,
        publish: { changed: () => undefined },
        activity: ((k: string) => (k === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
        isHelper: async () => false,
        isLeadOf: async () => false,
        nameOf: async ferret => NAMES[ferret],
        ferretFacts: async ferret => FACTS[ferret],
      });
      const said = await refusal(
        act === 'close' ? racing.closeTopic('zeus', topic.id, 'done') : racing.deleteTopic('zeus', topic.id, 'done'),
      );
      expect(said, act).toContain('holds an open question of Mira');
      expect(await stateOf(topic.id), act).toBe('open');
    }
  });
});

describe('what a tidy-up line is looked for among', () => {
  test('a line is found after 201 other archived topics were put away by themselves', async () => {
    const topic = await made('zeus');
    tick += 1;
    await topics.closeTopic('zeus', topic.id, 'early');
    for (let each = 0; each < 201; each += 1) {
      const filler = await made('zeus');
      await rig.store().commit({
        request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
        statements: [
          {
            sql: "UPDATE asks SET state = 'archived', closed_at = ? WHERE id = ?",
            params: [clock.now(), Number(filler.id.slice(1))],
          },
        ],
        changes: [],
      });
    }
    expect((await lines()).some(each => each.ask === topic.id)).toBe(true);
  });
});

describe('a lead ferret deletes a topic, and it comes back', () => {
  test('it leaves every list at once, stays readable by its number, takes no work from a ferret, and an open brings it back', async () => {
    const topic = await made('zeus');
    const item = await topics.createAgenda('asks', agenda(topic.id), meta('zeus'));
    tick += 1;
    expect(await topics.deleteTopic('zeus', topic.id, 'a wrong start')).toEqual({ deleted: true });
    // Out of every list, whatever the state asked for.
    for (const state of [['open'], ['archived']] as const) {
      const page = await topics.topics('asks', { state: [...state] });
      expect(page.rows.some(row => row.id === topic.id)).toBe(false);
    }
    // Still readable by its number; its item is untouched.
    expect((await topics.readTopic(topic.id, {} as never))?.topic).toBeDefined();
    expect(await stateOf(item.id)).toBe('open');
    expect(await refusal(topics.createAgenda('asks', agenda(topic.id), meta('zeus')))).toContain('deleted #T');
    expect((await lines()).find(each => each.ask === topic.id)).toMatchObject({
      kind: 'deleted',
      why: 'a wrong start',
    });
    // A second delete is nothing to do; an open brings it back into the open list.
    expect(await topics.deleteTopic('zeus', topic.id, 'again')).toEqual({ deleted: false });
    tick += 1;
    expect(await topics.openTopic('zeus', topic.id)).toEqual({ opened: true });
    expect((await topics.topics('asks', { state: ['open'] })).rows.some(row => row.id === topic.id)).toBe(true);
  });

  test('a ferret may not delete a topic the program waits on; the owner may', async () => {
    const topic = await made('zeus');
    await topics.raiseAgenda('board', agenda(topic.id), { ...meta('board'), raiseKey: `k:${crypto.randomUUID()}` });
    expect(await refusal(topics.deleteTopic('zeus', topic.id, 'x'))).toContain('program waits');
    expect(await stateOf(topic.id)).toBe('open');
    expect(await topics.deleteTopic('host', topic.id, undefined)).toEqual({ deleted: true });
  });

  test('a write that lands after the delete ends the hiding by itself (the fact counts only at its version)', async () => {
    const topic = await made('zeus');
    await topics.deleteTopic('zeus', topic.id, 'x');
    await rig.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [{ sql: 'UPDATE asks SET version = version + 1 WHERE id = ?', params: [Number(topic.id.slice(1))] }],
      changes: [],
    });
    expect((await lines()).some(each => each.ask === topic.id)).toBe(false);
    expect((await topics.topics('asks', { state: ['archived'] })).rows.some(row => row.id === topic.id)).toBe(true);
  });
});
