import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import daemon from '../../daemon/index.ts';
import { as, gateStanding } from '../support/callers.ts';
import type { ShownWord } from '../../contract/index.ts';

/** The ferrets of these tests: three that touch nobody but themselves. */
const ferrets = (): FakeFerrets => {
  const fake = new FakeFerrets();
  for (const id of ['f-own', 'f-other', 'f-lead']) fake.add({ id: id as never });
  return fake;
};

/** A host with one item of the ferret `f-own`; `item` is its id. */
const world = async () => {
  const store = new StubAsksV2Store();
  const asks: AsksApiV2 = store.view('ul');
  const item = await store.view('f-own').raise(
    {
      kind: 'choice',
      title: 'Which bed',
      why: 'Pick one.',
      options: [{ label: 'Left' }, { label: 'Right' }],
      raisedBy: 'agent',
      from: 'f-own',
      about: { kind: 'ferret', ref: 'f-own' },
    },
    { requestId: 'raise-1' },
  );
  const host = await testHost({ plugins: [daemon], gate: gateStanding, fakes: { asks, ferrets: ferrets() } });
  const at = `/v1/ul/words/item/${item}`;
  return { host, item, at };
};
const words = (response: { json<T>(): T }) => response.json<{ words: ShownWord[] }>().words;
const BED = { term: 'bed', meaning: 'A strip of earth' };

describe('the words of an item through the real host', () => {
  test('the ferret that raised it explains a word, the owner reads it on any device, and takes it off', async () => {
    const { host, at } = await world();
    const set = await host.request('PUT', at, { ...as('ferret/f-own'), body: { set: [BED] } });
    expect(set.status).toBe(200);
    expect(words(await host.request('GET', at, as('device/phone')))).toEqual([
      { ...BED, aliases: ['beds'], from: 'item' },
    ]);
    expect(words(await host.request('PUT', at, { body: { remove: ['BED'] } }))).toEqual([]);
    await host.stop();
  });

  test('another ferret reads and writes nothing there: the item is not there for it', async () => {
    const { host, at } = await world();
    expect((await host.request('PUT', at, { ...as('ferret/f-other'), body: { set: [BED] } })).status).toBe(404);
    expect((await host.request('GET', at, as('ferret/f-other'))).status).toBe(404);
    expect(words(await host.request('GET', at))).toEqual([]);
    await host.stop();
  });

  test('an item that is not there, a wrong kind and an unreadable place are said, and nothing is kept for them', async () => {
    const { host, item } = await world();
    const status = async (path: string, who?: string) =>
      (
        await host.request('PUT', `/v1/ul/words/${path}`, {
          ...(who === undefined ? {} : as(who)),
          body: { set: [BED] },
        })
      ).status;
    expect(await status('item/A999')).toBe(404);
    expect(await status(`topic/${item}`)).toBe(404);
    expect(await status('shelf/A1')).toBe(400);
    // A project's words are the repository's own UL.yaml: nothing is written for them.
    expect(await status('project/garden', 'ferret/f-own')).toBe(404);
    expect(await status('project/garden')).toBe(404);
    expect(await status('task/T1')).toBe(404);
    expect(words(await host.request('GET', '/v1/ul/words/project/garden', as('ferret/f-own')))).toEqual([]);
    await host.stop();
  });

  test('a place that is full refuses one more word and keeps what it has', async () => {
    const { host, at } = await world();
    const many = Array.from({ length: 100 }, (_, n) => ({ term: `w${n}x`, meaning: 'm' }));
    expect((await host.request('PUT', at, { body: { set: many } })).status).toBe(200);
    expect((await host.request('PUT', at, { body: { set: [BED] } })).status).toBe(409);
    expect(words(await host.request('GET', at))).toHaveLength(100);
    await host.stop();
  });
});

describe('an item’s words with its topic’s', () => {
  /** The item `A-item` is on the topic `A77`, which the same ferret raised; the stub store knows no topics, so the two reads say so. */
  const withTopic = async (topicRaisedBy = 'f-own') => {
    const store = new StubAsksV2Store();
    const base: AsksApiV2 = store.view('ul');
    const item = await store.view('f-own').raise(
      {
        kind: 'choice',
        title: 'Which bed',
        why: 'Pick one.',
        options: [{ label: 'Left' }, { label: 'Right' }],
        raisedBy: 'agent',
        from: 'f-own',
        about: { kind: 'ferret', ref: 'f-own' },
      },
      { requestId: 'raise-1' },
    );
    const topic = 'A77';
    const asks = new Proxy(base, {
      get(target, key) {
        if (key === 'readAgenda') return async (ref: string) => (ref === item ? { topic } : undefined);
        if (key === 'show') {
          return async (ref: string) =>
            ref === topic
              ? { ...(await target.show(item as never)), type: 'topic', from: topicRaisedBy }
              : target.show(ref as never);
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const host = await testHost({ plugins: [daemon], gate: gateStanding, fakes: { asks, ferrets: ferrets() } });
    return { host, item, topic };
  };

  test('the item’s word wins, the topic’s other words follow, and each says where it comes from', async () => {
    const { host, item, topic } = await withTopic();
    await host.request('PUT', `/v1/ul/words/topic/${topic}`, {
      body: {
        set: [
          { term: 'bed', meaning: 'The topic’s bed' },
          { term: 'heap', meaning: 'Where scraps rot' },
        ],
      },
    });
    await host.request('PUT', `/v1/ul/words/item/${item}`, {
      body: { set: [{ term: 'bed', meaning: 'This item’s bed' }] },
    });
    const read = words(await host.request('GET', `/v1/ul/words/item/${item}`, as('ferret/f-own')));
    expect(read.map(word => [word.term, word.from, word.meaning])).toEqual([
      ['bed', 'item', 'This item’s bed'],
      ['heap', 'topic', 'Where scraps rot'],
    ]);
    expect(words(await host.request('GET', `/v1/ul/words/topic/${topic}`)).map(word => word.from)).toEqual([
      'topic',
      'topic',
    ]);
    await host.stop();
  });

  test('a ferret reads the topic’s words with its item’s whoever leads the topic, as fy topic show reads any topic', async () => {
    const { host, item, topic } = await withTopic('f-lead');
    await host.request('PUT', `/v1/ul/words/topic/${topic}`, { body: { set: [{ term: 'heap', meaning: 'Scraps' }] } });
    await host.request('PUT', `/v1/ul/words/item/${item}`, { body: { set: [BED] } });
    const ferret = words(await host.request('GET', `/v1/ul/words/item/${item}`, as('ferret/f-own')));
    expect(ferret.map(word => word.term)).toEqual(['bed', 'heap']);
    const owner = words(await host.request('GET', `/v1/ul/words/item/${item}`));
    expect(owner.map(word => word.term)).toEqual(['bed', 'heap']);
    await host.stop();
  });
});
