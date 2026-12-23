import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bashEnvironment } from '../../../agent/tools/bash.ts';
import { defineTool } from '../../../agent/tools/define.ts';
import { z } from 'zod';
import { createMasker, isSecretName } from '../../../agent/tools/mask.ts';
import { createSpill } from '../../../agent/tools/truncate.ts';
import { cleanupRigs, makeRig } from './support.ts';

const KEY = 'sk-live-0123456789abcdef';
const touched: string[] = [];

function setEnv(name: string, value: string): void {
  touched.push(name);
  process.env[name] = value;
}

afterEach(() => {
  cleanupRigs();
  for (const name of touched.splice(0)) delete process.env[name];
});

describe('the masker', () => {
  test('names that look like credentials, and named ones, are secret', () => {
    expect(isSecretName('ANTHROPIC_API_KEY', {})).toBe(true);
    expect(isSecretName('PLAIN', {})).toBe(false);
    expect(isSecretName('PLAIN', { secretEnvNames: ['PLAIN'] })).toBe(true);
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

  test('the session token stays in the shell but its value is masked', () => {
    const shellEnv = {
      FY_SESSION_TOKEN: 'session-token-value',
      FY_TOKEN: 'fy-token-value-1',
      OTHER_TOKEN: 'other-token-value',
    };
    const own = { FY_SESSION_TOKEN: 'session-token-value' };
    expect(bashEnvironment({ shellEnv })).toEqual(own);
    // The agent names every credential variable a secret, so each is masked; the ferret's own one stays all the same.
    expect(bashEnvironment({ shellEnv, secretEnvNames: ['FY_TOKEN', 'FY_SESSION_TOKEN'] })).toEqual(own);
    const older = { FY_SESSION_BOARD_CAPABILITY: 'fys_board-value' };
    expect(bashEnvironment({ shellEnv: older, secretEnvNames: Object.keys(older) })).toEqual(older);
    expect(createMasker({ shellEnv: older, secretEnvNames: Object.keys(older) }).apply('a fys_board-value')).toBe(
      'a [redacted:FY_SESSION_BOARD_CAPABILITY]',
    );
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
    const stream = createMasker({}).stream();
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

describe('the spill file', () => {
  test('is masked', async () => {
    setEnv('FYH_T_SPILL_KEY', KEY);
    const rig = makeRig();
    const spill = createSpill(rig.home, undefined, createMasker({}));
    const file = await spill.write(`token=${KEY}\n`);
    expect(readFileSync(file, 'utf8')).toBe('token=[redacted:FYH_T_SPILL_KEY]\n');
  });
});

describe('every tool masks what it returns', () => {
  test('read, grep and an error all mask the key', async () => {
    setEnv('FYH_T_PROVIDER_KEY', KEY);
    const rig = makeRig({ secretEnvNames: ['FYH_T_PROVIDER_KEY'], ripgrep: false });
    writeFileSync(join(rig.cwd, 'environ'), `PATH=/bin\nFYH_T_PROVIDER_KEY=${KEY}\n`);
    const read = await rig.call('read', { filePath: join(rig.cwd, 'environ') });
    expect(read.text).toContain('[redacted:FYH_T_PROVIDER_KEY]');
    expect(read.text).not.toContain(KEY);
    const grep = await rig.call('grep', { pattern: 'FYH_T_PROVIDER_KEY' });
    expect(grep.text).toContain('[redacted:FYH_T_PROVIDER_KEY]');
    expect(grep.text).not.toContain(KEY);
    const missing = await rig.call('read', { filePath: join(rig.cwd, KEY) });
    expect(missing.ok).toBe(false);
    expect(missing.text).not.toContain(KEY);
  });

  test('a tool that throws anything has the key masked out of its message', async () => {
    setEnv('FYH_T_PROVIDER_KEY', KEY);
    const rig = makeRig();
    const spill = createSpill(rig.home, undefined, createMasker({}));
    const boom = (thrown: unknown) =>
      defineTool(
        {
          name: 'boom',
          kind: 'other',
          description: '',
          schema: z.object({}),
          run: async () => {
            throw thrown;
          },
        },
        spill,
      ).call({}, new AbortController().signal);
    expect((await boom(new Error(`bad ${KEY}`))).text).toBe('bad [redacted:FYH_T_PROVIDER_KEY]');
    expect((await boom(`bad ${KEY}`)).text).toBe('bad [redacted:FYH_T_PROVIDER_KEY]');
  });

  test('a long output cut by bytes is masked before it is cut', async () => {
    setEnv('FYH_T_PROVIDER_KEY', KEY);
    const rig = makeRig();
    const spill = createSpill(rig.home, undefined, createMasker({}));
    const out = await spill.output(`${'x'.repeat(30 * 1024)}\n${'y'.repeat(30 * 1024)}\n${KEY}`);
    expect(out.truncated).toBe(true);
    expect(out.content).not.toContain(KEY);
  });
});

describe('a live mask record (maskEnv)', () => {
  test('masks a value the shell never held, including one added after the masker was built', () => {
    const maskEnv: Record<string, string> = { OPENAI_API_KEY: 'launch-key-0123456789' };
    const mask = createMasker({ maskEnv, shellEnv: {}, secretEnvNames: ['OPENAI_API_KEY'] });
    expect(mask.apply('a launch-key-0123456789')).toBe('a [redacted:OPENAI_API_KEY]');
    maskEnv.OPENAI_API_KEY = 'renewed-key-0123456789';
    expect(mask.apply('b renewed-key-0123456789')).toBe('b [redacted:OPENAI_API_KEY]');
  });
});
