import { describe, it } from 'bun:test';
import should from 'should';
import type { KitProviderRow } from '@ferretry/plugin-runtimes/contract';
import { runsOn } from '../../daemon/lib/runtimes-kit/runs-on.ts';

const row = (
  id: string,
  label: string,
  detect: { hosts?: readonly string[]; variables?: readonly string[] },
): KitProviderRow => ({
  id,
  label,
  detect: { hosts: detect.hosts ?? [], variables: detect.variables ?? [], keyPrefixes: [] },
});
/** In the order Logins lists them: the key row stands before the profile row. */
const PROVIDERS = [
  row('amazon-bedrock-api-key', 'Amazon Bedrock (API key)', {
    variables: ['CLAUDE_CODE_USE_BEDROCK', 'AWS_BEARER_TOKEN_BEDROCK'],
  }),
  row('amazon-bedrock', 'Amazon Bedrock (AWS profile)', { variables: ['CLAUDE_CODE_USE_BEDROCK', 'AWS_PROFILE'] }),
  row('anthropic-api-key', 'Anthropic API key', { hosts: ['api.anthropic.com'] }),
  row('vercel-ai-gateway', 'Vercel AI Gateway', { hosts: ['ai-gateway.vercel.sh'], variables: ['AI_GATEWAY_*'] }),
];
const on = (env: unknown, settings: Record<string, unknown> = {}) => runsOn(settings, env, PROVIDERS);

describe('where the person’s own Claude Code runs', () => {
  it('should name Amazon Bedrock and the AWS profile', () => {
    should(on({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'acme', AWS_REGION: 'us-west-2' })).eql({
      preset: 'amazon-bedrock',
      name: 'Amazon Bedrock',
      detail: 'profile acme',
    });
    // A settings file may hold a number or a yes.
    should(on({ CLAUDE_CODE_USE_BEDROCK: 1, AWS_PROFILE: 'acme' })?.preset).equal('amazon-bedrock');
    should(on({ CLAUDE_CODE_USE_BEDROCK: true })).eql({ preset: 'amazon-bedrock', name: 'Amazon Bedrock' });
  });

  it('should know a Bedrock key from a profile, and say nothing of the key', () => {
    should(on({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_BEARER_TOKEN_BEDROCK: 'made-up' })).eql({
      preset: 'amazon-bedrock-api-key',
      name: 'Amazon Bedrock',
    });
  });

  it('should not repeat a profile name a login could not hold', () => {
    should(on({ CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'a b; c' })).eql({
      preset: 'amazon-bedrock',
      name: 'Amazon Bedrock',
    });
  });

  it('should find no Bedrock where its switch is off or missing', () => {
    for (const off of ['0', 'false', 'no', 'off', '', ' '])
      should(on({ CLAUDE_CODE_USE_BEDROCK: off, AWS_PROFILE: 'acme' })).equal(undefined);
    should(on({ AWS_PROFILE: 'acme' })).equal(undefined);
  });

  it('should let the cloud’s switch win over an address, and name no cloud it has no preset for', () => {
    should(on({ CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_BASE_URL: 'https://ai-gateway.vercel.sh' })?.name).equal(
      'Amazon Bedrock',
    );
    should(on({ CLAUDE_CODE_USE_ELSEWHERE: '1' })).equal(undefined);
  });

  it('should name Vercel by its address, and an own gateway by its host alone', () => {
    should(on({ ANTHROPIC_BASE_URL: 'https://ai-gateway.vercel.sh/claude-code', ANTHROPIC_AUTH_TOKEN: 'k' })).eql({
      preset: 'vercel-ai-gateway',
      name: 'Vercel AI Gateway',
    });
    const own = on({
      ANTHROPIC_BASE_URL: 'https://ada:hidden@Gate.Example.test/x?k=hidden',
      ANTHROPIC_AUTH_TOKEN: 'k',
    });
    should(own).eql({ name: 'gate.example.test', detail: 'your own gateway' });
  });

  it('should say that a key comes from a command, or that there is none', () => {
    const address = { ANTHROPIC_BASE_URL: 'https://gate.example.test' };
    should(on(address, { apiKeyHelper: '/bin/print-key' })?.lacksKey).equal('command');
    should(on(address)?.lacksKey).equal('none');
    should(on({ ...address, ANTHROPIC_API_KEY: 'k' }, { apiKeyHelper: '/bin/print-key' })?.lacksKey).equal(undefined);
  });

  it('should know a key of Anthropic’s own, at its own address too, and leave a long-lived sign-in alone', () => {
    const key = { preset: 'anthropic-api-key', name: 'Anthropic', detail: 'your API key' };
    should(on({ ANTHROPIC_API_KEY: 'k' })).eql(key);
    should(on({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).eql(key);
    should(on({ CLAUDE_CODE_OAUTH_TOKEN: 'k' })).equal(undefined);
    should(runsOn({}, { ANTHROPIC_API_KEY: 'k' }, [])).equal(undefined);
  });

  it('should find nothing where there is nothing to read', () => {
    for (const env of [undefined, null, 'text', ['a'], {}, { ANTHROPIC_BASE_URL: 'not an address' }])
      should(on(env)).equal(undefined);
    should(on({ ANTHROPIC_BASE_URL: 'ftp://gate.example.test' })).equal(undefined);
    should(on({ CLAUDE_CODE_USE_BEDROCK: { nested: true } })).equal(undefined);
  });
});
