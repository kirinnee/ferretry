import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli, { wordOf } from '../../cli/index.ts';

const rig = (
  answer: () => unknown = () => ({ words: [{ term: 'NAS', meaning: 'The disk at home', from: 'item' }] }),
) => {
  const calls: { route: string; init: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push({ route, init });
      return answer();
    },
  } as unknown as PluginClient;
  if (cli.build === undefined) throw new Error('the half has no build');
  const half = cli.build({
    client,
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
  } as never);
  const run = async (verb: 'ul show' | 'ul set' | 'ul remove', args: string[], options: Record<string, unknown> = {}) =>
    await half.verbs[verb]({ args, options } as never);
  return { run, calls, out, err };
};

describe('fy ul', () => {
  test('prints the words of an item, as lines or as JSON, and says when there is none', async () => {
    const t = rig();
    expect(await t.run('ul show', ['!A12'])).toBe(0);
    expect(t.out).toEqual(['NAS: The disk at home\n']);
    expect(t.calls[0]).toMatchObject({
      route: 'GET /v1/ul/words/:kind/:id',
      init: { params: { kind: 'item', id: 'A12' } },
    });
    await t.run('ul show', ['A12'], { json: true });
    expect(JSON.parse(t.out[1] ?? '')).toMatchObject({ words: [{ term: 'NAS' }] });
    const none = rig(() => ({ words: [] }));
    await none.run('ul show', ['A12']);
    expect(none.out).toEqual(['No word is explained there.\n']);
  });

  test('sets and removes words by name', async () => {
    const t = rig();
    expect(await t.run('ul set', ['A12', 'NAS|home disk=The disk = at home', 'bed=Earth'])).toBe(0);
    expect(await t.run('ul remove', ['A12', 'NAS'])).toBe(0);
    expect(t.calls.map(call => (call.init as { body: unknown }).body)).toEqual([
      {
        set: [
          { term: 'NAS', aliases: ['home disk'], meaning: 'The disk = at home' },
          { term: 'bed', meaning: 'Earth' },
        ],
        remove: [],
      },
      { set: [], remove: ['NAS'] },
    ]);
  });

  test('a wrong item, no word, a word without a meaning and a refusal are said in one line, and nothing is sent for the first three', async () => {
    const t = rig(() => {
      throw new ApiError(404, 'there is no such item', 'not_found');
    });
    expect(await t.run('ul show', ['twelve'])).toBe(1);
    expect(await t.run('ul set', ['A12'])).toBe(1);
    expect(await t.run('ul set', ['A12', 'NAS'])).toBe(1);
    expect(t.calls).toEqual([]);
    expect(await t.run('ul show', ['A12'])).toBe(1);
    expect(t.err.join('')).toContain('name an item or a topic: A12 or T12');
    expect(t.err.join('')).toContain('name at least one word');
    expect(t.err.join('')).toContain('"NAS": it needs "WORD=meaning"');
    expect(t.err.join('')).toContain('there is no such item');
    expect(() => wordOf('=x')).toThrow('"=x"');
  });
});
