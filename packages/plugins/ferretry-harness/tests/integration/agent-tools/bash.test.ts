// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/shell.test.ts — MIT, Copyright (c) 2025 opencode.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bashEnvironment } from '../../../agent/tools/bash.ts';
import { cleanupRigs, makeRig } from '../../unit/agent-tools/support.ts';

afterEach(cleanupRigs);

describe('bash', () => {
  test('runs in cwd and returns merged output', async () => {
    const rig = makeRig();
    const out = await rig.call('bash', { command: 'pwd; echo err 1>&2' });
    expect(out.ok).toBe(true);
    expect(out.text).toContain(rig.cwd);
    expect(out.text).toContain('err');
  });

  test('merged output is in the order the command wrote it, even when stderr closes first and a secret holds a tail back', async () => {
    // Arrange — a long secret in the environment makes the masker hold back the tail of each stream; stderr is closed
    // while stdout is still open, so its held tail is the first thing the stream's end would hand over.
    const rig = makeRig({
      shellEnv: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PROVIDER_KEY: 'sk-live-0123456789-0123456789-0123456789',
      },
      secretEnvNames: ['PROVIDER_KEY'],
    });

    // Act
    const out = await rig.call('bash', {
      command: 'echo first-line; echo second-line 1>&2; exec 2>&-; sleep 0.3; echo last-line',
    });

    // Assert — one stream, in write order: nothing from stderr lands inside, or ahead of, a line of stdout.
    expect(out.text).toBe('first-line\nsecond-line\nlast-line\n');
  });

  test('workdir is honoured; no output says so', async () => {
    const rig = makeRig();
    mkdirSync(join(rig.cwd, 'sub'));
    expect((await rig.call('bash', { command: 'pwd', workdir: 'sub' })).text).toContain(join(rig.cwd, 'sub'));
    expect((await rig.call('bash', { command: 'true' })).text).toBe('(no output)');
  });

  test('a non-zero exit is named', async () => {
    const rig = makeRig();
    const out = await rig.call('bash', { command: 'echo before; exit 3' });
    expect(out.text).toContain('before');
    expect(out.text).toContain('<shell_metadata>\nexit code: 3\n</shell_metadata>');
  });

  test('the timeout (milliseconds) kills the whole process group', async () => {
    const rig = makeRig();
    const mark = join(rig.cwd, 'survivor');
    const out = await rig.call('bash', { command: `(sleep 3; touch ${mark}) & sleep 30`, timeout: 300 });
    expect(out.text).toContain('terminated command after exceeding timeout 300 ms');
    await Bun.sleep(3500);
    expect(existsSync(mark)).toBe(false);
  });

  test('an abort signal stops the command', async () => {
    const rig = makeRig();
    const controller = new AbortController();
    const pending = rig.host.call('bash', { command: 'sleep 30' }, controller.signal);
    setTimeout(() => controller.abort(), 200);
    const out = await pending;
    expect(out.text).toContain('User aborted the command');
  });

  test('a timeout of zero or less is a schema error', async () => {
    const rig = makeRig();
    expect((await rig.call('bash', { command: 'true', timeout: 0 })).text).toContain('invalid arguments');
    expect((await rig.call('bash', { command: 'true', timeout: -5 })).text).toContain('invalid arguments');
  });

  test('big output is bounded to the tail, with the whole thing spilled to a file', async () => {
    const rig = makeRig();
    const out = await rig.call('bash', { command: 'seq 1 5000' });
    expect(out.text).toContain('...output truncated...');
    const file = /Full output saved to: (\S+)/.exec(out.text)?.[1] as string;
    expect(file.startsWith(join(rig.home, 'tool-output'))).toBe(true);
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(5000);
    expect(out.text).toContain('5000');
    expect(out.text.split('\n').length).toBeLessThan(2100);
    expect(Buffer.byteLength(out.text)).toBeLessThan(52 * 1024 + 200);
  });

  test('a single huge line is cut to its tail bytes', async () => {
    const rig = makeRig();
    const out = await rig.call('bash', { command: 'head -c 200000 /dev/zero | tr "\\0" x' });
    expect(Buffer.byteLength(out.text)).toBeLessThan(52 * 1024 + 300);
    expect(out.text).toContain('Full output saved to');
  });

  test('output far bigger than the spill buffer arrives whole (the pipes wait for the file)', async () => {
    const rig = makeRig();
    const out = await rig.call('bash', { command: 'seq 1 300000' });
    const file = /Full output saved to: (\S+)/.exec(out.text)?.[1] as string;
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(300000);
    expect(lines.at(-1)).toBe('300000');
  });

  test('stdin is closed: a command that reads input ends at once', async () => {
    const rig = makeRig();
    await rig.call('bash', { command: 'cat' });
  });

  test('the description is upstream’s template with this tool’s numbers', () => {
    const rig = makeRig();
    const spec = rig.host.list().find(s => s.name === 'bash');
    if (!spec) throw new Error('no bash tool');
    expect(spec.description).toContain('time out after 120000ms');
    expect(spec.description).toContain('exceeds 2000 lines or 51200 bytes');
    expect(spec.description).toContain(join(rig.home, 'tmp'));
  });
});

describe('the environment bash gets', () => {
  test('credential-looking names are dropped by default', () => {
    const saved = { ...process.env };
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.GITHUB_TOKEN = 'ghp';
    process.env.FY_SESSION_TOKEN = 't';
    process.env.MY_SECRET = 's';
    process.env.HARMLESS = 'ok';
    try {
      const env = bashEnvironment({});
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.FY_SESSION_TOKEN).toBe('t');
      expect(env.MY_SECRET).toBeUndefined();
      expect(env.HARMLESS).toBe('ok');
    } finally {
      for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'FY_SESSION_TOKEN', 'MY_SECRET', 'HARMLESS'])
        delete process.env[k];
      Object.assign(process.env, saved);
    }
  });

  test('named secrets AND credential-looking names are dropped even from an explicit environment', () => {
    const env = bashEnvironment({
      shellEnv: { PATH: '/bin', HOST_NAME: 'keep', MODE_TOKEN: 'forgotten-by-mode', PROVIDER: 'x', SKIPPED: undefined },
      secretEnvNames: ['PROVIDER'],
    });
    expect(env).toEqual({ PATH: '/bin', HOST_NAME: 'keep' });
  });

  test('a command cannot see the provider key', async () => {
    const rig = makeRig({
      shellEnv: { PATH: process.env.PATH, HOME: process.env.HOME, PROVIDER_KEY: 'sk-live' },
      secretEnvNames: ['PROVIDER_KEY'],
    });
    writeFileSync(join(rig.cwd, 'x'), '');
    const out = await rig.call('bash', { command: 'env' });
    expect(out.text).not.toContain('sk-live');
    expect(out.text).not.toContain('PROVIDER_KEY');
  });
});

describe('bash limits and fallbacks', () => {
  test('output past 100 MiB stops being written to the file, and says so once', async () => {
    const rig = makeRig();
    const out = await rig.call('bash', { command: 'head -c 400000000 /dev/zero | tr "\\0" x' });
    const file = /Full output saved to: (\S+)/.exec(out.text)?.[1] as string;
    const written = readFileSync(file, 'utf8');
    expect(written.split('[output file capped at 100 MiB]')).toHaveLength(2);
    expect(written.length).toBeLessThan(105000000);
  }, 120000);

  test('when the group cannot be signalled and the child will not take the signal, the call still returns', async () => {
    const rig = makeRig();
    const group = spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('ESRCH');
    });
    const own = spyOn(ChildProcess.prototype, 'kill').mockImplementation(() => {
      throw new Error('gone');
    });
    try {
      const controller = new AbortController();
      const pending = rig.host.call('bash', { command: 'sleep 1' }, controller.signal);
      setTimeout(() => controller.abort(), 150);
      expect((await pending).text).toContain('User aborted the command');
    } finally {
      group.mockRestore();
      own.mockRestore();
    }
  });
});
