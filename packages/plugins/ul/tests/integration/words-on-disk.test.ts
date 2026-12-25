/** The words of two items in their files: kept, served, and a damaged file takes only its own words. */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { testHost } from '@ferretry/kernel/testing';
import { type ShownWord, WORDS } from '../../contract/index.ts';
import ul from '../../daemon/index.ts';
import { gateStanding } from '../support/callers.ts';

const NAS = { term: 'NAS', meaning: 'The disk at home' };

describe('the files of the words', () => {
  test('one for each item; a damaged one is refused for reading and writing, stays as it is, and the other goes on', async () => {
    const store = new StubAsksV2Store();
    const raise = async (title: string) =>
      await store.view('f-own').raise(
        {
          kind: 'choice',
          title,
          why: 'Pick one.',
          options: [{ label: 'Left' }, { label: 'Right' }],
          raisedBy: 'agent',
          from: 'f-own',
          about: { kind: 'ferret', ref: 'f-own' },
        },
        { requestId: title.replaceAll(' ', '-') },
      );
    const [first, second] = [await raise('Which disk'), await raise('Which photos')];
    const host = await testHost({
      plugins: [ul],
      gate: gateStanding,
      fakes: { asks: store.view('ul') },
      everyDirectory: true,
    });
    const at = (item: string) => `/v1/ul/words/item/${item}`;
    for (const item of [first, second])
      expect((await host.request('PUT', at(item), { body: { set: [NAS] } })).status).toBe(200);
    const read = await host.request('GET', at(first));
    expect(read.json<{ words: ShownWord[] }>().words).toEqual([{ ...NAS, from: 'item' }]);

    host.state('ul').plant(WORDS, '{ not json', `item-${first}`);
    expect((await host.request('GET', at(first))).status).toBe(503);
    expect((await host.request('PUT', at(first), { body: { remove: ['NAS'] } })).status).toBe(503);
    expect(host.state('ul').raw(WORDS, `item-${first}`)).toBe('{ not json');
    expect((await host.request('GET', at(second))).status).toBe(200);
    await host.stop();
  });
});
