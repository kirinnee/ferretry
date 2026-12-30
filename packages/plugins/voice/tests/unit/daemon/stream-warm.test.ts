import { describe, expect, test } from 'bun:test';
import { ferret, owner, testHost } from '@ferretry/kernel/testing';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import voice from '../../../daemon/index.ts';
import { type WarmDeps, warmRoutes } from '../../../daemon/lib/stream/warm.ts';
import manifest from '../../../manifest.ts';
import { warmCall } from '../../support/daemon/warm-call.ts';

const rig = (
  options: {
    readonly speech?: 'ready' | 'not_installed';
    readonly reply?: 'ready' | 'absent';
    readonly fails?: boolean;
    readonly pressed?: () => void;
    readonly language?: string;
  } = {},
) => {
  const did: string[] = [];
  const asked: (string | undefined)[] = [];
  const logged: [string, unknown][] = [];
  let held: Promise<void> | undefined;
  const run = async (what: string): Promise<never[]> => {
    did.push(what);
    await held;
    if (options.fails === true) throw new Error('a model that does not load');
    return [];
  };
  const deps = {
    engine: {
      view: async (language?: string) => (void asked.push(language), { state: options.speech ?? 'ready' }),
      warm: async (language?: string) => (void asked.push(language), void (await run('speech'))),
    },
    reply: {
      view: async () => ({ state: options.reply ?? 'ready' }),
      warm: async (when?: { early: true }) => void (await run(when?.early === true ? 'reply' : 'late')),
    },
    log: { info: (message: string, fields: unknown) => logged.push([message, fields]) },
    pressed: options.pressed,
  } as unknown as WarmDeps;
  const route = warmRoutes(deps)['POST /v1/voice/warm'];
  const press = async () => {
    const response = await route(warmCall(options.language));
    await new Promise(resolve => setTimeout(resolve, 0));
    return response;
  };
  const hold = (until: Promise<void>): void => {
    held = until;
  };
  return { did, asked, logged, press, hold };
};

describe('POST /v1/voice/warm: a call was opened, so the models load before its stream does', () => {
  test('loads the speech models and the reply voice, on silence, and answers at once', async () => {
    const r = rig();
    expect((await r.press()).status).toBe(202);
    expect(r.did.sort()).toEqual(['reply', 'speech']);
    expect(r.logged).toEqual([]);
  });

  test.each([
    ['de', 'de'],
    ['ja', 'other'],
    ['EN', 'other'],
    [undefined, undefined],
  ])('the language a page names (%s) is asked for: %s', async (language, told) => {
    const r = rig({ language });
    await r.press();
    expect(r.asked).toEqual([told, told] as (string | undefined)[]);
  });

  test('is said to be a press before anything loads, so voice that was kept off may try again', async () => {
    const order: string[] = [];
    const r = rig({ pressed: () => void order.push(`pressed, ${r.did.length} loaded`) });
    await r.press();
    expect(order).toEqual(['pressed, 0 loaded']);
  });

  test('presses that come while a load is running ask for no second one', async () => {
    const r = rig();
    let landed = (): void => undefined;
    r.hold(
      new Promise(resolve => {
        landed = resolve;
      }),
    );
    await r.press();
    await r.press();
    await r.press();
    expect(r.did.sort()).toEqual(['reply', 'speech']);
    landed();
    await new Promise(resolve => setTimeout(resolve, 0));
    await r.press();
    expect(r.did).toHaveLength(4);
  });

  test('a machine without speech loads nothing; one without a reply voice loads the speech alone', async () => {
    const none = rig({ speech: 'not_installed' });
    await none.press();
    expect(none.did).toEqual([]);
    const deaf = rig({ reply: 'absent' });
    await deaf.press();
    expect(deaf.did).toEqual(['speech']);
  });

  test('a load that fails is one line in the log each, and never an error on the page', async () => {
    const r = rig({ fails: true });
    expect((await r.press()).status).toBe(202);
    expect(r.logged).toEqual([
      ['voice.warm.failed', { what: 'speech', code: 'engine_failed' }],
      ['voice.warm.failed', { what: 'reply', code: 'engine_failed' }],
    ]);
  });

  test('has the right the stream has: a person with voice.use, never a ferret', async () => {
    const declared = manifest.actions.routes.find(route => route.path === '/v1/voice/warm');
    expect(declared).toMatchObject({ caller: 'person', capability: { capability: 'voice', axis: 'use' } });
    const host = await testHost({
      plugins: [voice],
      fakes: { vault: new FakeVault(), gate: new FakeGate(), ferrets: new FakeFerrets() },
      fetch: () => new Response('no', { status: 503 }),
    });
    expect((await host.request('POST', '/v1/voice/warm', { as: ferret('f1') })).status).toBe(403);
    const answered = await host.request('POST', '/v1/voice/warm', { as: owner() });
    expect(answered.status).toBe(202);
    expect(answered.json()).toEqual({ loading: false });
  });
});
