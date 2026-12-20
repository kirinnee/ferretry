import { describe, expect, test } from 'bun:test';
import { emptyChildEnvironment, fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AcpLaunchRegistrationSchema, AcpHarnessEntrySchema } from '../../contract/harness-entry.ts';

const input = {
  key: 'new-agent',
  title: 'New Agent',
  version: '1.2.3',
  command: ['new-agent', '--stdio'] as [string, ...string[]],
};

describe('a registry ACP harness entry', () => {
  test('is data with an argv and a default resume method', () => {
    expect(AcpHarnessEntrySchema.parse(input)).toEqual({ ...input, resume: 'session/resume' });
    expect(
      AcpHarnessEntrySchema.parse({
        ...input,
        command: ['/opt/agent', 'acp'],
        quirk: 'agent-home',
        resume: 'session/load',
      }),
    ).toMatchObject({ quirk: 'agent-home', resume: 'session/load' });
  });

  test.each([
    { command: 'agent --stdio' },
    { command: [] },
    { command: ['../agent'] },
    { command: ['/opt/../agent'] },
    { command: ['/opt//agent'] },
    { command: ['/agent/'] },
    { command: ['/'] },
    { command: ['sh -c agent'] },
    { command: ['agent', 'bad\nword'] },
    { command: ['agent', 'bad\0word'] },
    { command: Array(129).fill('agent') },
    { key: 'Bad Key' },
    { key: 'x'.repeat(41) },
    { title: '' },
    { version: 'latest' },
    { quirk: 'https://example.invalid/plugin.ts' },
    { resume: 'auto' },
    { source: 'run()' },
  ])('refuses malformed entry %j', change => {
    expect(AcpHarnessEntrySchema.safeParse({ ...input, ...change }).success).toBe(false);
  });

  test('a launch registration requires every private selector, a working folder and the opaque environment', () => {
    const env = emptyChildEnvironment();
    const launch = {
      harness: 'acp:new-agent',
      ferret: 'f1',
      program: 'env',
      args: [
        'HOME=/private',
        'XDG_CONFIG_HOME=/private/config',
        'XDG_DATA_HOME=/private/data',
        'XDG_STATE_HOME=/private/state',
        'XDG_CACHE_HOME=/private/cache',
        'TMPDIR=/private/tmp',
        '/opt/agent',
        '--stdio',
      ],
      cwd: '/work',
      env,
    };
    const parsed = AcpLaunchRegistrationSchema.parse(launch);
    expect(parsed).toEqual({ ...launch, program: 'env' as const, ferret: ferretId('f1'), cwd: fenced('/work') });
    expect(parsed.env).toBe(env);
    for (const change of [
      { program: 'sh' },
      { args: ['/opt/agent'] },
      { args: [...launch.args.slice(0, 6), 'relative'] },
      { args: ['HOME=/other', ...launch.args.slice(1)] },
      { cwd: 'relative' },
      { env: undefined },
      { env: {} },
      { env: { names: 'invalid' } },
      { env: [] },
    ])
      expect(AcpLaunchRegistrationSchema.safeParse({ ...launch, ...change }).success).toBe(false);
  });
});
