import { expect, test } from 'bun:test';
import { emptyChildEnvironment, fenced, ferretId, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { launchRegistration, refusedRegisteredLaunch } from '../../daemon/lib/registered-launch.ts';
import { AcpRunner, type AcpDeps } from '../../daemon/runner.ts';

const env = emptyChildEnvironment();
const spec = { ...sampleLaunchSpec('acp:example'), home: fenced('/private'), folder: fenced('/work') };
const descriptor = launchRegistration(spec, ['/opt/agent', '--stdio'], env);
const command = [descriptor.program, ...descriptor.args];
const launch = { harness: descriptor.harness, ferret: descriptor.ferret, command, cwd: descriptor.cwd, env };

test('ACP captures an immutable whole launch without opening its exact Vault environment handle', () => {
  expect(descriptor.program).toBe('env');
  expect(descriptor.args).toEqual([
    'HOME=/private',
    'XDG_CONFIG_HOME=/private/config',
    'XDG_DATA_HOME=/private/data',
    'XDG_STATE_HOME=/private/state',
    'XDG_CACHE_HOME=/private/cache',
    'TMPDIR=/private/tmp',
    '/opt/agent',
    '--stdio',
  ]);
  expect(descriptor.env).toBe(env);
  expect(descriptor.cwd).toBe(fenced('/work'));
  expect(Object.isFrozen(descriptor)).toBe(true);
  expect(Object.isFrozen(descriptor.args)).toBe(true);
  expect(refusedRegisteredLaunch(launch, descriptor)).toBeUndefined();
});

test('a missing private prefix, changed value, extra variable or changed executable/arguments is refused', () => {
  for (const changed of [
    [],
    ['env', '/opt/agent', '--stdio'],
    ['sh', ...descriptor.args],
    ['env', 'HOME=/different', ...descriptor.args.slice(1)],
    ['env', 'EXTRA=value', ...descriptor.args],
    ['env', ...descriptor.args, '--extra'],
    ['env', ...descriptor.args.slice(0, 6), '/other', '--stdio'],
  ])
    expect(refusedRegisteredLaunch({ ...launch, command: changed }, descriptor)).toBeDefined();
});

test('a different working folder or even an equal-looking environment capability is refused', () => {
  expect(refusedRegisteredLaunch({ ...launch, harness: 'acp:other' }, descriptor)).toBeDefined();
  expect(refusedRegisteredLaunch({ ...launch, ferret: ferretId('other-ferret') }, descriptor)).toBeDefined();
  expect(refusedRegisteredLaunch({ ...launch, cwd: fenced('/other') }, descriptor)).toBeDefined();
  expect(refusedRegisteredLaunch({ ...launch, env: emptyChildEnvironment() }, descriptor)).toBeDefined();
});

test.each(['start', 'resume'] as const)('a mismatched placement never reaches spawn at %s', async method => {
  for (const placed of [
    ['sh', ...descriptor.args],
    ['env', ...descriptor.args.slice(1)],
    [...command.slice(0, -1)],
    [...command, '--extra'],
    ['env', 'HOME=/changed', ...descriptor.args.slice(1)],
    ['env', 'EXTRA=value', ...descriptor.args],
  ]) {
    let spawns = 0;
    const runner = new AcpRunner({
      children: { reap: async () => [] },
      pending: { take: async () => undefined },
      transcripts: { toolIds: async () => ({ correlate: (id: string) => id }) },
      mcp: async () => ok([]),
      log: { warn() {} },
      place: async () => ok(placed),
      spawn: {
        start() {
          spawns += 1;
          throw new Error('spawn must not be reached');
        },
      },
    } as unknown as AcpDeps);
    runner.registerLaunch(descriptor, () => true);
    const input = {
      ...launch,
      acp: { mcpServers: [], resume: 'session/resume' as const, permissions: 'ask' as const },
    };
    const result = method === 'start' ? await runner.start(input) : await runner.resume(input, 'session-1');
    expect(result).toEqual({ ok: false, error: 'failed' });
    expect(spawns).toBe(0);
  }
});
