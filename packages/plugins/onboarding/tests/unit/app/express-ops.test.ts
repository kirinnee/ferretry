import { describe, expect, it } from 'bun:test';
import { REAL_PROVIDER_PRESET_CATALOG, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { type ExpressTool, type Have, haveOf } from '../../../app/features/express/express-model.ts';
import {
  FirstFerretFailed,
  finishSignIn,
  freeName,
  getTool,
  hasWorkingLogin,
  HELLO,
  isSaved,
  leftWords,
  loginEnvironment,
  sayHello,
  takeKey,
  takeProfile,
  wordsOf,
} from '../../../app/features/express/express-ops.ts';
import { z } from 'zod';
import { expressMachine as machine, helloMachine, KEY } from '../../fixtures/express-machine.ts';

const AT = '2026-12-22T19:00:00.000Z' as never;
const have = (id: string) => {
  const found = haveOf(id);
  if (found === undefined) throw new Error(id);
  return found;
};

describe('takeKey', () => {
  it('files the key, makes a login that only names it, and asks the provider', async () => {
    const fake = machine('ok');
    expect(await takeKey(fake.client, have('deepseek'), 'claude-code', KEY)).toEqual({
      kind: 'works',
      login: 'deepseek',
      secret: 'DEEPSEEK_API_KEY',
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
  it('takes away a key whose saving was never answered, and names both before it writes', async () => {
    const fake = machine('ok');
    const { call } = fake.client;
    const said: unknown[] = [];
    const client = {
      call: (async (route: string, init?: never) => {
        const answer = await call(route as never, init as never);
        if (route === 'POST /v1/secrets') throw new Error('the connection was lost');
        return answer;
      }) as unknown as typeof call,
    };
    const answer = await takeKey(client, have('deepseek'), 'claude-code', KEY, names => said.push(names));
    expect(answer.kind).toBe('failed');
    expect(said).toEqual([{ login: 'deepseek', secret: 'DEEPSEEK_API_KEY' }]);
    expect([...fake.secrets]).toEqual([]);
  });
  it('never touches a login that was there before', async () => {
    const fake = machine('rejected', ['DEEPSEEK_API_KEY']);
    fake.logins.add('deepseek');
    await takeKey(fake.client, have('deepseek'), 'claude-code', KEY);
    expect([[...fake.logins], [...fake.secrets]]).toEqual([['deepseek'], ['DEEPSEEK_API_KEY']]);
  });
  it('a company that cannot be reached is not a bad key', async () => {
    expect(await takeKey(machine('unreachable').client, have('glm'), 'claude-code', KEY)).toEqual({
      kind: 'failed',
      words: 'It could not be reached.',
    });
  });
  it('a company with no free check goes on: the first answer is the check', async () => {
    expect((await takeKey(machine('not_testable').client, have('kimi'), 'codex', KEY)).kind).toBe('unchecked');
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

describe('whether a login works', () => {
  type Word = 'ready' | 'refresh_due' | 'needs_sign_in' | 'checking';
  /** A machine with one Claude login in this state. */
  const standing = (word: Word, more: object = {}) => ({
    call: (async () => ({
      format: 1,
      machine: 'm',
      logins: [{ ...sampleLogin('claude'), ...more, status: { ...sampleLogin('claude').status, word } }],
    })) as never,
  });

  it('counts one that is just being checked, so no second sign-in is prepared beside it', async () => {
    const works = async (word: Word, more?: object) => await hasWorkingLogin(standing(word, more), 'claude-code');
    expect([await works('ready'), await works('refresh_due'), await works('checking')]).toEqual([true, true, true]);
    expect(await works('needs_sign_in')).toBe(false);
    expect(await hasWorkingLogin(standing('ready'), 'codex')).toBe(false);
  });

  it('knows a saved one only once the machine has checked it: until then nobody knows', async () => {
    expect([await isSaved(standing('ready'), 'claude'), await isSaved(standing('refresh_due'), 'claude')]).toEqual([
      true,
      true,
    ]);
    expect([await isSaved(standing('needs_sign_in'), 'claude'), await isSaved(standing('ready'), 'other')]).toEqual([
      false,
      false,
    ]);
    expect(await isSaved(standing('checking'), 'claude').catch((cause: Error) => cause.message)).toBe(
      'This computer is still checking that login. Try again in a moment.',
    );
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
    expect(await finishSignIn(client, 'f1', 'code', 0)).toEqual({ kind: 'signed-in', login: 'claude' });
  });
  const answeringWith = (answer: object) => ({ call: async () => answer }) as never;
  it('a code refused in words keeps the sign-in waiting: refused, with the machine’s sentence', async () => {
    const client = answeringWith({ outcome: 'refused', reason: 'That is not the address.' });
    expect(await finishSignIn(client, 'f1', 'code')).toEqual({ kind: 'refused', words: 'That is not the address.' });
  });
  it('a conflict or an unconfirmed answer still ends it', async () => {
    for (const outcome of ['conflict', 'unconfirmed'])
      expect(await finishSignIn(answeringWith({ outcome, reason: 'No.' }), 'f1', 'code')).toEqual({
        kind: 'failed',
        words: 'No.',
      });
  });
  it('a refused code asks for a new one', async () => {
    const client = answering([flow('awaiting-code', { verificationUrl: url, lastCode: 'rejected' })]);
    expect(await finishSignIn(client, 'f1', 'code')).toMatchObject({ kind: 'open', rejected: true });
  });
});

describe('the first ferret', () => {
  const hello = (fake: ReturnType<typeof helloMachine>) =>
    sayHello(fake.client, have('deepseek'), 'claude-code', 'deepseek', 'request-1');

  it('starts in the small project on the login’s own runtime, and its last words are the answer', async () => {
    const fake = helloMachine({ folderTaken: true });
    await getTool(fake.client, 'claude-code');
    expect(await hello(fake)).toEqual({
      ferret: 'f1',
      name: 'juniper',
      runtime: 'deepseek',
      words: 'Hello! What should we build?',
    });
    expect(fake.starts).toEqual([
      {
        requestId: 'request-1',
        body: {
          runtime: '/bin/deepseek',
          folder: '/home/sam/my-first-ferret-project',
          mode: 'interactive',
          prompt: HELLO,
        },
      },
    ]);
  });

  it('becomes the default only when the default there cannot start', async () => {
    const old = (available: boolean) => helloMachine({ defaultRuntime: 'mine', others: [{ name: 'mine', available }] });
    const [working, broken, none] = [old(true), old(false), helloMachine()];
    for (const fake of [working, broken, none]) await hello(fake);
    expect([working.defaults, broken.defaults, none.defaults]).toEqual([[], ['deepseek'], ['deepseek']]);
  });

  it.each([
    ['question', 'What should we build?'],
    ['recovered', 'Hello!'],
  ] as const)('a %s is an answer too', async (how, words) => {
    expect((await hello(helloMachine({ hello: how }))).words).toBe(words);
  });

  it.each([
    ['reported', 'There is no money left on your DeepSeek account.'],
    ['error', 'DeepSeek answered with an error: the request was refused'],
    ['stopped', 'Claude Code stopped before DeepSeek answered.'],
  ] as const)('a first ferret that %s is a failure in one sentence, never an answer', async (how, words) => {
    const failed = await hello(helloMachine({ hello: how })).catch((cause: unknown) => cause);
    expect(failed).toBeInstanceOf(FirstFerretFailed);
    expect((failed as Error).message).toContain(words);
  });
});

describe('Amazon Bedrock with an AWS profile', () => {
  const bedrock = haveOf('bedrock') as Have;
  const added = (calls: readonly { readonly route: string; readonly body: unknown }[]) =>
    calls.find(call => call.route === 'POST /v1/logins/changes')?.body;

  it('names the profile and the region, and files no key', async () => {
    const m = machine('not_testable');
    const names: unknown[] = [];
    const answer = await takeProfile(m.client, bedrock, 'claude-code', { profile: 'acme', region: 'eu-west-1' }, made =>
      names.push(made),
    );
    expect(answer).toEqual({ kind: 'unchecked', login: 'bedrock' });
    expect(names).toEqual([{ login: 'bedrock' }]);
    expect(added(m.calls)).toMatchObject({
      kind: 'login.add',
      id: 'bedrock',
      harness: 'claude-code',
      store: 'environment',
      preset: 'amazon-bedrock',
      env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'eu-west-1' },
      cloudCredential: 'aws-profile:acme',
    });
    expect([...m.secrets]).toEqual([]);
  });

  it('leaves nothing behind when the machine refuses, and says why', async () => {
    const m = machine('ok', [], 'POST /v1/logins/changes/:changeId/apply');
    const answer = await takeProfile(m.client, bedrock, 'claude-code', { profile: 'acme', region: 'us-east-1' });
    expect(answer.kind).toBe('failed');
    expect([...m.logins]).toEqual([]);
  });

  it('says so where this computer has no such provider', async () => {
    const m = machine('ok');
    const { cloud: _cloud, ...plain } = bedrock;
    expect(await takeProfile(m.client, plain, 'claude-code', { profile: 'a', region: 'us-east-1' })).toEqual({
      kind: 'failed',
      words: 'This computer cannot use Amazon Bedrock in Claude Code.',
    });
  });

  it('with a key, files it and keeps the region the person gave', async () => {
    const m = machine('not_testable');
    const answer = await takeKey(m.client, bedrock, 'claude-code', KEY, undefined, { AWS_REGION: 'eu-west-1' });
    expect(answer).toEqual({ kind: 'unchecked', login: 'bedrock', secret: 'AWS_BEARER_TOKEN_BEDROCK' });
    expect(added(m.calls)).toMatchObject({
      preset: 'amazon-bedrock-api-key',
      env: { AWS_REGION: 'eu-west-1', AWS_BEARER_TOKEN_BEDROCK: '${secret:AWS_BEARER_TOKEN_BEDROCK}' },
    });
  });
});
