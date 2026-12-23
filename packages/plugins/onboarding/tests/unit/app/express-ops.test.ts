import { describe, expect, it } from 'bun:test';
import { REAL_PROVIDER_PRESET_CATALOG } from '@ferretry/plugin-logins/contract/testing';
import { type ExpressTool, haveOf } from '../../../app/features/express/express-model.ts';
import {
  finishSignIn,
  freeName,
  leftWords,
  loginEnvironment,
  takeKey,
  wordsOf,
} from '../../../app/features/express/express-ops.ts';
import { z } from 'zod';

const AT = '2026-12-22T19:00:00.000Z' as never;
const KEY = 'sk-made-up-key-000000';
const have = (id: string) => {
  const found = haveOf(id);
  if (found === undefined) throw new Error(id);
  return found;
};

/** A made-up machine: a vault, logins and one provider that answers `code`. Every call is kept, bodies too. */
function machine(code: 'ok' | 'rejected' | 'unreachable' | 'not_testable', vault: string[] = [], fail?: string) {
  const calls: { route: string; body: unknown }[] = [];
  const logins = new Set<string>();
  const secrets = new Set(vault);
  let staged: { kind: string; id: string } | undefined;
  const client = {
    call: async (route: string, init: { params?: Record<string, string>; body?: unknown } = {}): Promise<unknown> => {
      calls.push({ route, body: init.body });
      if (route === fail) throw new Error(`refused while holding ${KEY}`);
      switch (route) {
        case 'GET /v1/logins/presets':
          return REAL_PROVIDER_PRESET_CATALOG;
        case 'GET /v1/secrets':
          return { secrets: [...secrets].map(name => ({ name })) };
        case 'POST /v1/secrets':
          secrets.add((init.body as { name: string }).name);
          return {};
        case 'DELETE /v1/secrets/:name':
          secrets.delete(init.params?.name ?? '');
          return undefined;
        case 'GET /v1/logins':
          return { format: 1, machine: 'm', logins: [] };
        case 'POST /v1/logins/changes':
          staged = init.body as { kind: string; id: string };
          return { id: 'c1', change: staged, summary: 's', consequences: [], expiresAt: AT, state: 'pending' };
        case 'POST /v1/logins/changes/:changeId/apply':
          if (staged?.kind === 'login.add') logins.add(staged.id);
          else logins.delete(staged?.id ?? '');
          return { outcome: 'applied' };
        case 'POST /v1/logins/:loginId/test':
          return {
            loginId: init.params?.loginId,
            ok: code === 'ok',
            code,
            message: 'It could not be reached.',
            spent: 'nothing',
            at: AT,
          };
        default:
          throw new Error(`no answer for ${route}`);
      }
    },
  };
  return { client: client as never, calls, logins, secrets };
}

describe('takeKey', () => {
  it('files the key, makes a login that only names it, and asks the provider', async () => {
    const fake = machine('ok');
    expect(await takeKey(fake.client, have('deepseek'), 'claude-code', KEY)).toEqual({
      kind: 'works',
      login: 'deepseek',
    });
    expect([...fake.secrets]).toEqual(['DEEPSEEK_API_KEY']);
    const holding = fake.calls.filter(call => JSON.stringify(call.body ?? '').includes(KEY)).map(call => call.route);
    expect(holding).toEqual(['POST /v1/secrets']);
  });
  it('takes a refused key away again, login and secret', async () => {
    const fake = machine('rejected');
    expect(await takeKey(fake.client, have('deepseek'), 'claude-code', KEY)).toEqual({ kind: 'refused' });
    expect([[...fake.secrets], [...fake.logins]]).toEqual([[], []]);
  });
  it('never writes over a key another login may use', async () => {
    const fake = machine('rejected', ['DEEPSEEK_API_KEY']);
    await takeKey(fake.client, have('deepseek'), 'claude-code', KEY);
    expect([...fake.secrets]).toEqual(['DEEPSEEK_API_KEY']);
  });
  it('a company that cannot be reached is not a bad key', async () => {
    expect(await takeKey(machine('unreachable').client, have('glm'), 'claude-code', KEY)).toEqual({
      kind: 'failed',
      words: 'It could not be reached.',
    });
  });
  it('a company with no free check goes on: the first answer is the check', async () => {
    expect((await takeKey(machine('not_testable').client, have('kimi'), 'codex', KEY)).kind).toBe('works');
  });
  it('never says the key, whoever wrote the sentence', async () => {
    const answer = await takeKey(machine('ok', [], 'POST /v1/logins/changes').client, have('glm'), 'claude-code', KEY);
    expect(answer.kind).toBe('failed');
    expect(JSON.stringify(answer)).not.toContain(KEY);
  });
});

describe('the login it makes', () => {
  it('names the key by reference and carries only the one tool’s variables', () => {
    for (const [id, tool] of [
      ['openrouter', 'claude-code'],
      ['openrouter', 'codex'],
    ] as readonly [string, ExpressTool][]) {
      const preset = REAL_PROVIDER_PRESET_CATALOG.presets.find(item => item.id === have(id).preset);
      if (preset === undefined) throw new Error(id);
      const env = loginEnvironment(preset, tool, 'OPENROUTER_API_KEY_2');
      const wanted = preset.variables
        .filter(variable => variable.harnesses.includes(tool))
        .map(variable => variable.name);
      expect(Object.keys(env).every(name => wanted.includes(name))).toBe(true);
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the reference as the machine writes it.
      expect(Object.values(env)).toContain('${secret:OPENROUTER_API_KEY_2}');
    }
  });
  it('takes the first free name', () => {
    expect(freeName('glm', new Set(), '-')).toBe('glm');
    expect(freeName('glm', new Set(['glm', 'glm-2']), '-')).toBe('glm-3');
  });
});

describe('what is left', () => {
  const usage = (provider: object) =>
    ({
      fiveHour: {},
      weekly: {},
      provider: {
        source: 'none',
        via: 'endpoint',
        windows: [],
        exhausted: false,
        unverified: false,
        at: AT,
        ...provider,
      },
    }) as never;
  it('is money, or a share of the plan, always what is LEFT, and nothing when nobody said', () => {
    expect(leftWords(usage({ balance: { amount: 12.4, currency: 'USD' } }))).toBe('$12.40 left');
    expect(leftWords(usage({ windows: [{ label: 'key', unit: 'usd', used: 7.5, limit: 50 }] }))).toBe('$42.50 left');
    expect(
      leftWords(
        usage({
          windows: [
            { label: '5h', usedPercent: 4 },
            { label: 'week', usedPercent: 15 },
          ],
        }),
      ),
    ).toBe('85% left');
    expect(leftWords(usage({ via: 'transcript', balance: { amount: 1, currency: 'USD' } }))).toBeUndefined();
    expect(leftWords(undefined)).toBeUndefined();
  });
});

describe('the sentences', () => {
  it('an answer nobody can read is one plain sentence, never the reader’s own complaint', () => {
    const cause = z.object({ a: z.string() }).safeParse({}).error;
    expect(wordsOf(cause)).not.toMatch(/invalid|expected|\[|\{/iu);
  });
});

describe('finishSignIn', () => {
  const flow = (state: string, more: object = {}) => ({
    harness: 'claude-code',
    flowId: 'f1',
    loginId: 'claude',
    identity: 'claude-code:claude',
    startedAt: AT,
    expiresAt: AT,
    state,
    ...more,
  });
  const url = 'https://claude.example.test/oauth';
  const answering = (reads: object[]) =>
    ({
      call: async (route: string) =>
        route.startsWith('POST')
          ? { outcome: 'accepted', flow: flow('awaiting-code', { verificationUrl: url }) }
          : reads.shift(),
    }) as never;
  it('waits past "still waiting for a code" until the tool has answered', async () => {
    const client = answering([flow('awaiting-code', { verificationUrl: url }), flow('complete')]);
    expect(await finishSignIn(client, 'f1', 'code')).toEqual({ kind: 'signed-in', login: 'claude' });
  });
  it('a refused code asks for a new one', async () => {
    const client = answering([flow('awaiting-code', { verificationUrl: url, lastCode: 'rejected' })]);
    expect(await finishSignIn(client, 'f1', 'code')).toMatchObject({ kind: 'open', rejected: true });
  });
});
