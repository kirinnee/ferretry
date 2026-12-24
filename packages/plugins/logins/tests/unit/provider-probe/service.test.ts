import { describe, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { builtInPresets } from '../../../daemon/lib/presets/catalog.ts';
import type { Credential } from '../../../daemon/lib/shared/credential.ts';
import { CredentialSchema } from '../../support/credential.ts';
import type { ProviderPreset } from '../../../daemon/lib/presets/schema.ts';
import { LoginTestResultSchema } from '../../../contract/index.ts';
import should from 'should';
import type { ProviderProbePlan } from '../../../daemon/lib/provider-probe/plan.ts';
import type { ProviderProbePort } from '../../../daemon/lib/provider-probe/ports.ts';
import { ProviderProbeService, probeCode } from '../../../daemon/lib/provider-probe/service.ts';
import type { AuthorizedOutcome } from '@ferretry/core-vault/contract';

const PRESETS = builtInPresets();
const preset = (id: string): ProviderPreset => PRESETS.find(entry => entry.id === id) as ProviderPreset;
const login = (input: Record<string, unknown>): Credential =>
  CredentialSchema.parse({ store: 'environment', ...input });

/** The fake port: answers from a script and remembers every plan. It never touches the network. */
class ScriptedProbe implements ProviderProbePort {
  readonly plans: ProviderProbePlan[] = [];
  /** One answer each time, the last one for ever. */
  constructor(
    private readonly outcome: AuthorizedOutcome = { kind: 'completion', payload: { data: [] } },
    private readonly later: AuthorizedOutcome = outcome,
  ) {}
  async probe(plan: ProviderProbePlan): Promise<AuthorizedOutcome> {
    this.plans.push(plan);
    return this.plans.length === 1 ? this.outcome : this.later;
  }
}

const serviceWith = (probe: ScriptedProbe) => {
  let tick = 100;
  return new ProviderProbeService({
    probe,
    clock: { monotonicMs: () => (tick += 25), now: () => '2026-10-16T09:00:00.000Z' as Instant, pause: async () => {} },
  });
};

const KIMI = login({ harness: 'claude', preset: 'kimi', env: { ANTHROPIC_AUTH_TOKEN: '${secret:MOONSHOT_API_KEY}' } });

describe('the two hosts only GitHub Copilot and Mistral send a key to', () => {
  const HOSTS = [
    ['github-copilot-api-key', 'https://api.github.com/user'],
    ['mistral', 'https://api.mistral.ai/v1/models'],
  ] as const;
  const KEY = '${secret:DEEPSEEK_API_KEY}';
  /** A DeepSeek login, and a preset file of this machine that sends its Test to somebody else's address. */
  const strayPreset = (url: string): ProviderPreset => {
    const deepseek = preset('deepseek');
    if (deepseek.test.kind !== 'request') throw new Error('the DeepSeek Test is one free read');
    return { ...deepseek, origin: 'file', test: { ...deepseek.test, url } };
  };
  const keyVariable = (preset('deepseek').test as { readonly keyVariable: string }).keyVariable;

  it.each(HOSTS)('should ask %s by its own built-in preset only', (id, url) => {
    const asking = PRESETS.filter(
      entry =>
        'url' in entry.test &&
        new URL(entry.test.url.replace(/[{}]/gu, 'x'), 'https://own.test').host === new URL(url).host,
    );
    should(asking.map(entry => entry.id)).deepEqual([id]);
  });

  it.each(HOSTS)('should refuse another login before anything is sent (%s)', async (_id, url) => {
    // Arrange
    const probe = new ScriptedProbe();
    const credential = login({ harness: 'claude', preset: 'deepseek', env: { [keyVariable]: KEY } });

    // Act
    const actual = await serviceWith(probe).test(
      { id: 'deepseek', credential, preset: strayPreset(url) },
      { allowInference: true },
    );

    // Assert
    should(actual).containDeep({ ok: false, code: 'refused', spent: 'nothing' });
    should(actual.message).containEql(new URL(url).host);
    should(probe.plans).be.empty();
  });

  it.each(HOSTS)('should send it only where the person wrote that address into the login (%s)', async (_id, url) => {
    // Arrange
    const probe = new ScriptedProbe();
    const credential = login({
      harness: 'claude',
      preset: 'deepseek',
      env: { [keyVariable]: KEY, ANTHROPIC_BASE_URL: new URL(url).origin },
    });

    // Act
    await serviceWith(probe).test({ id: 'deepseek', credential, preset: strayPreset(url) }, { allowInference: false });

    // Assert
    should(probe.plans.map(plan => plan.request.url)).deepEqual([url]);
  });
});

describe('ProviderProbeService', () => {
  it('should prove a key with one free read, and say so in a fixed sentence', async () => {
    // Arrange
    const probe = new ScriptedProbe();

    // Act
    const actual = LoginTestResultSchema.parse(
      await serviceWith(probe).test(
        { id: 'kimi', credential: KIMI, preset: preset('kimi') },
        { allowInference: false },
      ),
    );

    // Assert
    should(actual).deepEqual({
      loginId: 'kimi',
      ok: true,
      code: 'ok',
      message: 'The provider accepted this login.',
      spent: 'nothing',
      latencyMs: 25,
      at: '2026-10-16T09:00:00.000Z',
    });
    should(probe.plans).have.length(1);
  });

  it('should send nothing that spends without consent, and one token with it', async () => {
    // Arrange
    const probe = new ScriptedProbe();
    const credential = login({
      harness: 'claude',
      preset: 'qwen-coding-plan',
      env: {
        ANTHROPIC_BASE_URL: 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic',
        ANTHROPIC_AUTH_TOKEN: '${secret:DASHSCOPE_API_KEY}',
        ANTHROPIC_MODEL: 'qwen3.7-plus',
      },
    });
    const subject = { id: 'qwen', credential, preset: preset('qwen-coding-plan') };

    // Act
    const asked = await serviceWith(probe).test(subject, { allowInference: false });
    const sent = await serviceWith(probe).test(subject, { allowInference: true });

    // Assert
    should(asked).containDeep({ ok: false, code: 'consent_required', spent: 'nothing' });
    should(asked).not.have.property('latencyMs');
    should(sent).containDeep({ ok: true, spent: 'one-token' });
    should(probe.plans).have.length(1);
  });

  it('should spend nothing when the key is missing, and say so', async () => {
    const actual = await serviceWith(new ScriptedProbe({ kind: 'secret_missing' })).test(
      { id: 'kimi', credential: KIMI, preset: preset('kimi') },
      { allowInference: false },
    );
    should(actual).containDeep({ code: 'not_set', spent: 'nothing' });
  });

  it.each([
    [
      'a login that signs in',
      CredentialSchema.parse({ harness: 'claude', store: 'ferretry' }),
      preset('kimi'),
      /Check now/u,
    ],
    ['a login with no preset', KIMI, undefined, /not made from a preset/u],
    [
      'a preset with no Test',
      login({ harness: 'claude', cloudCredential: 'aws-profile:a' }),
      preset('amazon-bedrock'),
      /request signing/u,
    ],
  ])('should not test %s', async (_label, credential, entry, message) => {
    // Arrange
    const probe = new ScriptedProbe();

    // Act
    const actual = await serviceWith(probe).test({ id: 'x', credential, preset: entry }, { allowInference: true });

    // Assert
    should(actual).containDeep({ ok: false, code: 'not_testable', spent: 'nothing' });
    should(actual.message).match(message);
    should(probe.plans).be.empty();
  });
});

describe('probeCode', () => {
  it.each([
    [{ kind: 'completion', payload: {} }, 'ok'],
    [{ kind: 'oversized' }, 'ok'],
    [{ kind: 'unreadable' }, 'malformed'],
    [{ kind: 'secret_missing' }, 'not_set'],
    [{ kind: 'vault_damaged' }, 'vault_damaged'],
    [{ kind: 'timeout' }, 'timeout'],
    [{ kind: 'unreachable' }, 'unreachable'],
    [{ kind: 'refused' }, 'refused'],
    [{ kind: 'status', status: 401 }, 'rejected'],
    [{ kind: 'status', status: 403 }, 'rejected'],
    [{ kind: 'status', status: 429 }, 'rate_limited'],
    [{ kind: 'status', status: 529 }, 'rate_limited'],
    [{ kind: 'status', status: 404 }, 'provider_error'],
  ] as const)('should read %j as %s', (outcome, code) => {
    should(probeCode(outcome as AuthorizedOutcome)).equal(code);
  });
});

describe('a refusal a company hides in a 200 answer', () => {
  const GLM = { code: 401, msg: 'token expired or incorrect', success: false };
  const MINIMAX = { base_resp: { status_code: 1004, status_msg: 'login fail: Please carry the API secret key' } };
  const answers = (payload: unknown): AuthorizedOutcome => ({ kind: 'completion', payload });
  const KEYS = {
    'zai-glm': { ANTHROPIC_AUTH_TOKEN: '${secret:ZAI_API_KEY}' },
    minimax: { ANTHROPIC_API_KEY: '${secret:MINIMAX_API_KEY}' },
    'custom-gateway': { ANTHROPIC_BASE_URL: 'https://gateway.example.test', ANTHROPIC_AUTH_TOKEN: '${secret:MY_KEY}' },
  };
  const tested = async (id: keyof typeof KEYS, first: unknown, later: unknown = first) => {
    const probe = new ScriptedProbe(answers(first), answers(later));
    const credential = login({ harness: 'claude', preset: id, env: KEYS[id] });
    const result = await serviceWith(probe).test({ id, credential, preset: preset(id) }, { allowInference: false });
    return { code: result.code, message: result.message, asked: probe.plans.length };
  };

  it('should say the key was refused, in the very words GLM and MiniMax use (recorded 2026-12-22 with an invented key)', async () => {
    const glm = await tested('zai-glm', GLM);
    should(glm.message).containEql('refused this key');
    should([glm.code, (await tested('minimax', MINIMAX)).code]).eql(['rejected', 'rejected']);
    should((await tested('minimax', { base_resp: { status_code: 2049 } })).code).equal('rejected');
  });

  it('should ask again before it believes one: MiniMax says it under load for a key that works', async () => {
    const works = { base_resp: { status_code: 0 }, model_remains: [] };
    should(await tested('minimax', MINIMAX, works)).containEql({ code: 'ok', asked: 2 });
    should((await tested('minimax', MINIMAX)).asked).equal(3);
    should((await tested('minimax', works)).asked).equal(1);
  });

  it('should still accept a key that works, and one with no plan to report', async () => {
    should((await tested('zai-glm', { code: 200, success: true, data: { limits: [] } })).code).equal('ok');
    // Not about the key: a valid pay-as-you-go key may have no plan to read.
    should((await tested('zai-glm', { code: 500, msg: 'no plan', success: false })).code).equal('ok');
    should((await tested('minimax', { base_resp: { status_code: 1008 } })).code).equal('ok');
    for (const payload of [null, 'text', [], { data: [] }, { code: 401 }])
      should((await tested('zai-glm', payload)).code).equal('ok');
  });

  it('should send a Test that spends a token once only, whatever its answer says', async () => {
    const probe = new ScriptedProbe(answers({ ...GLM, code: 403 }));
    const qwen = login({
      harness: 'claude',
      preset: 'qwen-coding-plan',
      env: {
        ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        ANTHROPIC_AUTH_TOKEN: '${secret:MY_KEY}',
        ANTHROPIC_MODEL: 'glm-5.3',
      },
    });
    const actual = await serviceWith(probe).test(
      { id: 'mine', credential: qwen, preset: preset('qwen-coding-plan') },
      { allowInference: true },
    );
    should(probe.plans.map(plan => plan.kind === 'authorized' && plan.spends)).eql(['one-token']);
    should(actual).containEql({ code: 'ok', spent: 'one-token' });
  });

  it('should read no other company’s answer that way', async () => {
    should(await tested('custom-gateway', { data: [], ...MINIMAX })).containEql({ code: 'ok', asked: 1 });
    should((await tested('custom-gateway', { ...GLM, code: 403 })).code).equal('ok');
  });
});
