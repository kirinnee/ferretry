import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli, { crossingOf, FORM } from '../../cli/index.ts';
import { readContextsFile } from '../../daemon/lib/contexts-file.ts';
import { SHOP } from '../support/shop.ts';

const rig = (answer: () => unknown) => {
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
  const run = async (verb: 'ddd' | 'ddd set' | 'ddd remove', args: string[], options: Record<string, unknown> = {}) =>
    await half.verbs[verb === 'ddd' ? 'ddd [thing]' : verb]({ args, options } as never);
  return { run, calls, out, err };
};

describe('fy ddd', () => {
  test('prints the contexts of the project, or as JSON, or why there is none', async () => {
    const shop = { file: 'CONTEXTS.yaml', ...readContextsFile(SHOP), notes: ['A note.'] };
    const t = rig(() => shop);
    expect(await t.run('ddd', [])).toBe(0);
    expect(t.out[0]).toStartWith('CONTEXTS.yaml:\nOrders: What a customer asked for');
    expect(t.out[0]).toContain('  folders: services/orders, web/checkout\n');
    expect(t.out[0]).toContain('  may use Stock for the free amount of a thing through services/stock/api\n');
    expect(t.out[0]).toEndWith('A note.\n');
    await t.run('ddd', [], { json: true });
    expect(JSON.parse(t.out[1] ?? '')).toEqual(shop);
    const none = rig(() => ({ contexts: [], notes: ['This project names no contexts.'] }));
    await none.run('ddd', []);
    // No file: the form of one stands under it, and it is a form the reader takes whole.
    expect(none.out).toEqual([`This project names no contexts.\n\n${FORM}\n`]);
    const form = readContextsFile(FORM.slice(FORM.indexOf('contexts:'), FORM.indexOf('\n\nEach needs')));
    expect([form.contexts.map(each => each.name), form.notes]).toEqual([['Orders', 'Stock'], []]);
  });

  test('prints what stands on a thing, by its id with or without its mark', async () => {
    const t = rig(() => ({ lines: ['Orders: x', 'Stays in Orders.'], crosses: false }));
    expect(await t.run('ddd', ['&F12'])).toBe(0);
    expect(t.calls[0]).toMatchObject({ route: 'GET /v1/ddd/marks/:id', init: { params: { id: 'F12' } } });
    expect(t.out).toEqual(['Orders: x\nStays in Orders.\n']);
    await t.run('ddd', ['A7'], { json: true });
    expect(JSON.parse(t.out[1] ?? '')).toEqual({ lines: ['Orders: x', 'Stays in Orders.'], crosses: false });
    const none = rig(() => ({ lines: [], crosses: false }));
    await none.run('ddd', ['A7']);
    expect(none.out).toEqual(['A7 names no context.\n']);
  });

  test('sets contexts and crossings, says that the plan must be written now, and takes them off', async () => {
    const t = rig(() => ({ lines: ['Crosses into Stock: a = b'], crosses: true }));
    expect(await t.run('ddd set', ['F12', 'Orders'], { cross: ['Stock= a = b'] })).toBe(0);
    expect(await t.run('ddd set', ['F12', 'Orders'], { cross: 'Stock=x' })).toBe(0);
    expect(t.calls[0]).toMatchObject({
      route: 'PUT /v1/ddd/marks/:id',
      init: { params: { id: 'F12' }, body: { contexts: ['Orders'], crossings: [{ context: 'Stock', why: 'a = b' }] } },
    });
    expect(t.out[0]).toContain('Now write the plan (again): each crossing stands in it as a new decision.');
    // A task's ferret is also told how each step of its Approach begins; a topic's is not, nor is one that takes the context off.
    expect(t.out[0]).toContain('Begin each step of your plan\'s Approach with its context: "Orders: …".');
    const topic = rig(() => ({ lines: ['Orders: x'], crosses: false }));
    expect(await topic.run('ddd set', ['A7', 'Orders'])).toBe(0);
    expect(topic.out[0]).not.toContain('Begin each step');
    const gone = rig(() => ({ lines: [], crosses: false }));
    expect(await gone.run('ddd remove', ['F12'])).toBe(0);
    expect(gone.out[0]).not.toContain('Begin each step');
    const off = rig(() => ({ lines: [], crosses: false }));
    expect(await off.run('ddd remove', ['F12'])).toBe(0);
    expect(off.calls[0]?.init).toMatchObject({ body: { contexts: [], crossings: [] } });
    expect(off.out).toEqual(['F12 names no context.\n']);
  });

  test('a wrong id, no context, a crossing without a why and a refusal are said in one line', async () => {
    const t = rig(() => {
      throw new ApiError(404, 'there is no F12 you work on', 'not_found');
    });
    expect(await t.run('ddd', ['twelve'])).toBe(1);
    expect(await t.run('ddd set', [])).toBe(1);
    expect(await t.run('ddd set', ['F12'])).toBe(1);
    expect(await t.run('ddd set', ['F12', 'Orders'], { cross: ['Stock'] })).toBe(1);
    expect(t.calls).toEqual([]);
    expect(await t.run('ddd', ['F12'])).toBe(1);
    const said = t.err.join('');
    for (const line of [
      'name a task (F12)',
      'name the context it stands in',
      '"Stock": a crossing is',
      'there is no F12',
    ])
      expect(said).toContain(line);
    expect(() => crossingOf('=x')).toThrow('"=x"');
  });
});
