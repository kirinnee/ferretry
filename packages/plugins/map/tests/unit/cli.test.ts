import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';

const rig = (
  answer: (init: { signal?: AbortSignal }) => unknown,
  env: Record<string, string> = { FY_SESSION_ID: 'f-me' },
) => {
  const calls: { route: string; init: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  if (cli.build === undefined) throw new Error('the half has no build');
  const slept: unknown[] = [];
  const half = cli.build({
    client: {
      call: async (route: string, init: { signal?: AbortSignal }) => {
        calls.push({ route, init });
        return await answer(init);
      },
    } as unknown as PluginClient,
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
    env,
    // Time passes at once.
    sleep: async (delay: unknown) => {
      slept.push(delay);
    },
  } as never);
  const run = async (verb: keyof typeof half.verbs, args: string[], options: Record<string, unknown> = {}) =>
    await half.verbs[verb]({ args, options } as never);
  return { run, calls, out, err, slept };
};

describe('fy map', () => {
  test('prints every part, of the ferret it runs in or of the one named', async () => {
    const t = rig(() => ({ parts: ['one', 'two'] }));
    expect(await t.run('map [ferret]', [])).toBe(0);
    await t.run('map [ferret]', ['nova']);
    expect(t.out).toEqual(['one\n\ntwo\n', 'one\n\ntwo\n']);
    expect(t.calls.map(({ init }) => init)).toEqual([{ params: { ferret: 'f-me' } }, { params: { ferret: 'nova' } }]);
  });

  test('--part prints one part, nothing for one that is not there, and gives up on a daemon that does not answer', async () => {
    const t = rig(() => ({ text: 'one' }));
    await t.run('map [ferret]', [], { part: '1' });
    expect(t.calls[0]).toMatchObject({
      route: 'GET /v1/map/:ferret/parts/:part',
      init: { params: { ferret: 'f-me', part: '1' } },
    });
    const none = rig(() => ({}));
    expect(await none.run('map [ferret]', [], { part: '4' })).toBe(0);
    expect([t.out, none.out]).toEqual([['one\n'], []]);
    const late = rig(
      ({ signal }) =>
        new Promise((_, no) => {
          if (signal?.aborted === true) no(new Error('late'));
          signal?.addEventListener('abort', () => no(new Error('late')));
        }),
    );
    expect(await late.run('map [ferret]', [], { part: '1' })).toBe(1);
    expect([late.out, late.err]).toEqual([[], ['late\n']]);
  });

  test('next says what stands now and the words it replaced; add and done say what they did', async () => {
    const t = rig(() => ({ id: 'F152', text: 'measure', replaced: 'restart' }));
    await t.run('map next', ['F152', 'measure']);
    expect(t.calls[0]).toMatchObject({
      route: 'PUT /v1/map/:ferret/steps/:id',
      init: { params: { ferret: 'f-me', id: 'F152' }, body: { text: 'measure' } },
    });
    const cleared = rig(() => ({ id: 'T4' }));
    await cleared.run('map next', ['T4', '']);
    const note = rig(() => ({ id: 'N3' }));
    await note.run('map add', ['the numbers']);
    const done = rig(() => ({ closed: ['N3 closed: the numbers'] }));
    await done.run('map done', ['N3']);
    expect([...t.out, ...cleared.out, ...note.out, ...done.out]).toEqual([
      'F152 | next: measure It was: restart\n',
      'T4 | next: not set\n',
      'N3 stands on your map until `fy map done N3`.\n',
      'N3 closed: the numbers\n',
    ]);
  });

  test('outside a ferret it asks for a name', async () => {
    const t = rig(() => ({ parts: [] }), {});
    expect(await t.run('map [ferret]', [])).toBe(1);
    expect(t.err).toEqual(['this runs inside a ferret: name one, `fy map <ferret>`\n']);
    expect(t.calls).toEqual([]);
  });
});
