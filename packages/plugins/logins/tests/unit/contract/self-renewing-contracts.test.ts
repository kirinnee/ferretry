/**
 * The contracts the self-renewing-logins work builds on (P0): a login file's `provider`, `token` and
 * `tokenIssuedAt`, a view's `ended` level and sign-in counter, and the request and answer shapes of the 1-year token
 * login. Nothing here has a behaviour yet; these pin what parses and what is refused.
 */
import { describe, it } from 'bun:test';
import { config } from '@ferretry/kernel/host';
import should from 'should';
import {
  LOGINS_CONFIG,
  LOGIN_ENDED_REASONS,
  LoginEndedSchema,
  LoginFileSchema,
  LoginTokenCodeRequestSchema,
  LoginTokenCodeResponseSchema,
  LoginTokenStartResponseSchema,
  LoginViewSchema,
} from '../../../contract/index.ts';

const BASE = { harness: 'claude-code', store: 'environment' } as const;
const INSTANT = '2026-12-08T17:14:00.000Z';

describe('LoginFileSchema: provider, token, tokenIssuedAt', () => {
  it('parses a file with none of them (all are optional)', () => {
    const parsed = LoginFileSchema.parse(BASE);
    should(parsed.provider).be.undefined();
    should(parsed.token).be.undefined();
    should(parsed.tokenIssuedAt).be.undefined();
  });

  it('parses a file with all of them', () => {
    const parsed = LoginFileSchema.parse({
      ...BASE,
      provider: 'anthropic',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
      token: '${secret:CLAUDE_TOKEN_WORK}',
      tokenIssuedAt: INSTANT,
    });
    should(parsed.provider).equal('anthropic');
    should(parsed.token).equal('${secret:CLAUDE_TOKEN_WORK}');
  });

  // The personal / work label is gone from logins, but an old file may still carry it: it is accepted and ignored.
  it('accepts an old `pool` key and ignores it, while refusing any other unknown key', () => {
    const parsed = LoginFileSchema.safeParse({ ...BASE, pool: 'personal' });
    should(parsed.success).be.true();
    if (parsed.success) should(parsed.data.pool).be.undefined();
    should(LoginFileSchema.safeParse({ ...BASE, colour: 'red' }).success).be.false();
  });

  it('keeps a login file with `pool: personal` a good login through the kernel, with nothing carried on', () => {
    const text = 'harness: claude-code\nstore: host\npool: personal\n';
    const result = config.evaluateConfig({
      def: LOGINS_CONFIG,
      path: 'logins/old.yaml',
      disk: { kind: 'text', text },
      accepted: { etag: 'stale', text },
      digest: value => String(value.length),
      binary: 'fy',
    });
    should(result.state).equal('ok');
    should(result.issues).be.empty();
    should(result.value).not.be.undefined();
    should((result.value as Record<string, unknown>).pool).be.undefined();
  });

  it('refuses a provider that is not anthropic or openai', () => {
    should(LoginFileSchema.safeParse({ ...BASE, provider: 'google' }).success).be.false();
  });

  it('refuses a raw token, a reference inside other text, two references and a malformed one', () => {
    for (const token of [
      'sk-ant-oat01-raw-token-value',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
      'Bearer ${secret:CLAUDE_TOKEN_WORK}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
      '${secret:A}${secret:B}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a secret reference is the literal text `${secret:NAME}`
      '${secret:lower-case}',
      '',
    ]) {
      should(LoginFileSchema.safeParse({ ...BASE, token }).success).be.false();
    }
  });

  it('refuses a tokenIssuedAt that is not an instant', () => {
    should(LoginFileSchema.safeParse({ ...BASE, tokenIssuedAt: 'last week' }).success).be.false();
  });
});

describe('LoginEndedSchema', () => {
  it('names exactly four reasons', () => {
    should([...LOGIN_ENDED_REASONS]).eql(['time_limit', 'refresh_expired', 'revoked', 'rejected']);
  });

  it('round-trips an ended level and refuses an unknown reason or an extra field', () => {
    const ended = { signIn: 3, reason: 'time_limit', since: INSTANT };
    should(LoginEndedSchema.parse(ended)).eql(ended);
    should(LoginEndedSchema.safeParse({ ...ended, reason: 'because' }).success).be.false();
    should(LoginEndedSchema.safeParse({ ...ended, token: 'x' }).success).be.false();
  });

  it('is carried by a login view next to provider and the sign-in counter, all optional', () => {
    const shape = LoginViewSchema.shape;
    for (const key of ['ended', 'provider', 'signInCounter'] as const) {
      should(shape[key].safeParse(undefined).success).be.true();
    }
    should(shape.signInCounter.safeParse(2).success).be.true();
    should(shape.signInCounter.safeParse(-1).success).be.false();
    should(shape.provider.safeParse('openai').success).be.true();
  });
});

describe('the token login request and answer shapes', () => {
  it('start answers a https url, and nothing else', () => {
    should(
      LoginTokenStartResponseSchema.safeParse({ url: 'https://claude.ai/oauth/authorize?code=true' }).success,
    ).be.true();
    should(LoginTokenStartResponseSchema.safeParse({ url: 'javascript:alert(1)' }).success).be.false();
    should(LoginTokenStartResponseSchema.safeParse({ url: 'https://claude.ai/', token: 'x' }).success).be.false();
  });

  it('code takes one bounded non-empty code and nothing else', () => {
    should(LoginTokenCodeRequestSchema.safeParse({ code: 'abc#def' }).success).be.true();
    should(LoginTokenCodeRequestSchema.safeParse({ code: '' }).success).be.false();
    should(LoginTokenCodeRequestSchema.safeParse({ code: 'x'.repeat(4_097) }).success).be.false();
    should(LoginTokenCodeRequestSchema.safeParse({ code: 'a', extra: 1 }).success).be.false();
  });

  it('code answers ok:true or a refusal with a sentence', () => {
    should(LoginTokenCodeResponseSchema.safeParse({ ok: true }).success).be.true();
    should(
      LoginTokenCodeResponseSchema.safeParse({ ok: false, reason: 'That code was not accepted.' }).success,
    ).be.true();
    should(LoginTokenCodeResponseSchema.safeParse({ ok: false }).success).be.false();
  });
});
