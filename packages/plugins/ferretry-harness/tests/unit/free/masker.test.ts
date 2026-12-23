// The strict tools' masker (agent/tools/mask.ts), which free mode reuses: its own behaviour, without the strict tools.
import { afterEach, describe, expect, test } from 'bun:test';
import { createMasker, isDroppedFromShell, isSecretName } from '../../../agent/tools/mask.ts';

const KEY = 'sk-live-0123456789abcdef';
const touched: string[] = [];

function setEnv(name: string, value: string): void {
  touched.push(name);
  process.env[name] = value;
}

afterEach(() => {
  for (const name of touched.splice(0)) delete process.env[name];
});

describe('the masker', () => {
  test('names that look like credentials, and named ones, are secret', () => {
    expect(isSecretName('ANTHROPIC_API_KEY', {})).toBe(true);
    expect(isSecretName('PLAIN', {})).toBe(false);
    expect(isSecretName('PLAIN', { secretEnvNames: ['PLAIN'] })).toBe(true);
  });

  test('bash drops named secrets and credential-looking names, but keeps the session’s own token', () => {
    expect(isDroppedFromShell('PLAIN', {})).toBe(false);
    expect(isDroppedFromShell('PLAIN', { secretEnvNames: ['PLAIN'] })).toBe(true);
    expect(isDroppedFromShell('MY_SERVICE_SECRET', {})).toBe(true);
    expect(isDroppedFromShell('FY_SESSION_TOKEN', {})).toBe(false);
    // The ferret's own credential stays though the agent names it a secret (so that it is masked); the owner's never does.
    expect(isDroppedFromShell('FY_SESSION_TOKEN', { secretEnvNames: ['FY_SESSION_TOKEN'] })).toBe(false);
    expect(isDroppedFromShell('FY_TOKEN', {})).toBe(true);
    expect(isDroppedFromShell('FY_TOKEN', { secretEnvNames: ['FY_TOKEN'] })).toBe(true);
  });

  test('a value of a dropped variable becomes [redacted:NAME]; short and empty values are left alone', () => {
    setEnv('FYH_T_PROVIDER', KEY);
    setEnv('FYH_T_SHORT_TOKEN', 'abc');
    setEnv('FYH_T_EMPTY_TOKEN', '');
    const mask = createMasker({ secretEnvNames: ['FYH_T_PROVIDER'] });
    expect(mask.apply(`a ${KEY} b ${KEY} abc`)).toBe('a [redacted:FYH_T_PROVIDER] b [redacted:FYH_T_PROVIDER] abc');
    expect(mask.apply('nothing here')).toBe('nothing here');
  });

  test('the host-named environment is covered too, and the longest value wins over one inside it', () => {
    const mask = createMasker({
      shellEnv: { A_TOKEN: 'abcdefgh', B_TOKEN: 'abcdefghijkl', C: 'not-a-secret-value', D_TOKEN: undefined },
    });
    expect(mask.apply('abcdefghijkl abcdefgh not-a-secret-value')).toBe(
      '[redacted:B_TOKEN] [redacted:A_TOKEN] not-a-secret-value',
    );
  });

  test('the session token’s value is masked', () => {
    const shellEnv = { FY_SESSION_TOKEN: 'session-token-value', FY_TOKEN: 'fy-token-value-1' };
    expect(createMasker({ shellEnv }).apply('a session-token-value b fy-token-value-1')).toBe(
      'a [redacted:FY_SESSION_TOKEN] b [redacted:FY_TOKEN]',
    );
  });

  test('an environment set after the masker was built is still covered', () => {
    const mask = createMasker({});
    expect(mask.apply(KEY)).toBe(KEY);
    setEnv('FYH_T_LATE_KEY', KEY);
    expect(mask.apply(KEY)).toBe('[redacted:FYH_T_LATE_KEY]');
  });

  test('a stream masks a value split across chunks and holds back only the tail it needs', () => {
    setEnv('FYH_T_SPLIT_KEY', KEY);
    const stream = createMasker({}).stream();
    const out = [stream.push('hello sk-live-0123'), stream.push('456789abcdef and more'), stream.flush()];
    expect(out.join('')).toBe('hello [redacted:FYH_T_SPLIT_KEY] and more');
    expect(out[0]?.includes('sk-live')).toBe(false);
    expect(stream.flush()).toBe('');
  });

  test('a stream with nothing to hide loses nothing', () => {
    const stream = createMasker({ shellEnv: {} }).stream();
    expect(stream.push('plain ') + stream.push('text') + stream.flush()).toBe('plain text');
    expect(stream.flush()).toBe('');
  });

  test('a complete value that straddles the hold-back edge is not cut in half', () => {
    setEnv('FYH_T_EDGE_KEY', KEY);
    const stream = createMasker({}).stream();
    const first = stream.push(`xx${KEY}yy`);
    expect(first).not.toContain('sk-live');
    expect(first + stream.flush()).toBe('xx[redacted:FYH_T_EDGE_KEY]yy');
  });
});
