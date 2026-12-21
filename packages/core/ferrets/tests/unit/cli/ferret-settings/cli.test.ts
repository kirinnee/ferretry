import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli from '../../../../cli/index.ts';
import { FERRET_SETTINGS_ROUTE } from '../../../../cli/lib/ferret-settings/gateway.ts';
import manifest from '../../../../manifest.ts';

/**
 * `fy ferret model | effort | fast` as the shell runs them: a fake guarded client, what each verb asks the daemon, what it
 * prints and how it exits. The daemon's decisions are proved where it makes them; here a refusal is only worded.
 */

const RECEIPT = {
  ferret: 'f1',
  outcome: 'applied',
  change: { model: 'haiku', effort: 'low' },
  summary: 'Applied to f1: model haiku, effort low.',
};
const QUEUED = {
  ferret: 'f1',
  outcome: 'queued',
  change: { model: 'haiku' },
  summary: 'Queued for f1: model haiku. It applies after this turn.',
};

interface Call {
  readonly route: string;
  readonly init?: { params?: Record<string, string>; body?: unknown; headers?: Record<string, string> };
}

async function run(
  verb: string,
  args: readonly string[],
  options: Record<string, string | boolean>,
  world: { env?: Record<string, string>; answer?: unknown; refuse?: Error } = {},
) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, init: init as Call['init'] });
      if (world.refuse !== undefined) throw world.refuse;
      return (world.answer ?? RECEIPT) as never;
    },
    subscribe: () => () => undefined,
  };
  const half = cli.build?.({
    manifest,
    client,
    env: world.env ?? { FY_SESSION_ID: 'f1' },
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
  } as never);
  const handler = (half!.verbs as Record<string, (invocation: unknown) => Promise<number>>)[verb]!;
  const code = await handler({ args, options, verb });
  return { code, calls, out: out.join(''), err: err.join('') };
}

describe('fy ferret model', () => {
  test('changes the ferret it runs inside, with the effort in the same change, and prints the receipt', async () => {
    const result = await run('ferret model <model>', ['haiku'], { effort: 'low' });
    expect(result.code).toBe(0);
    expect(result.out).toBe('Applied to f1: model haiku, effort low.\n');
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]?.route).toBe(FERRET_SETTINGS_ROUTE);
    expect(result.calls[0]?.init).toMatchObject({
      params: { ferretId: 'f1' },
      body: { model: 'haiku', effort: 'low' },
    });
    expect(result.calls[0]?.init?.headers?.['x-fy-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
  });

  test('says when it applies after this turn', async () => {
    const result = await run('ferret model <model>', ['haiku'], {}, { answer: QUEUED });
    expect(result.out).toContain('It applies after this turn.');
    expect(result.code).toBe(0);
  });

  test('--ferret names another ferret, and --json prints the receipt', async () => {
    const result = await run('ferret model <model>', ['haiku'], { ferret: 'f3', json: true });
    expect(result.calls[0]?.init?.params).toEqual({ ferretId: 'f3' });
    expect(JSON.parse(result.out)).toEqual(RECEIPT);
  });

  test('outside a ferret with no --ferret it refuses with usage, asking the daemon nothing', async () => {
    const result = await run('ferret model <model>', ['haiku'], {}, { env: {} });
    expect(result.code).toBe(2);
    expect(result.err).toContain('inside a ferret');
    expect(result.calls).toEqual([]);
  });

  test("a refusal prints the harness's own words and exits non-zero", async () => {
    const result = await run(
      'ferret model <model>',
      ['gpt-9'],
      {},
      { refuse: Object.assign(new Error('gpt-9 is not available on wrapper claude-auto'), { status: 422 }) },
    );
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('gpt-9 is not available on wrapper claude-auto');
    expect(result.out).toBe('');
  });
});

describe('fy ferret effort', () => {
  test('sends the effort alone', async () => {
    const result = await run('ferret effort <level>', ['high'], {});
    expect(result.calls[0]?.init?.body).toEqual({ effort: 'high' });
    expect(result.code).toBe(0);
  });
});

describe('fy ferret fast', () => {
  test('on and off send the switch', async () => {
    expect((await run('ferret fast <state>', ['on'], {})).calls[0]?.init?.body).toEqual({ fast: true });
    expect((await run('ferret fast <state>', ['OFF'], {})).calls[0]?.init?.body).toEqual({ fast: false });
  });

  test('anything else is a usage error and asks the daemon nothing', async () => {
    const result = await run('ferret fast <state>', ['maybe'], {});
    expect(result.code).toBe(2);
    expect(result.err).toContain('"on" or "off"');
    expect(result.calls).toEqual([]);
  });
});
