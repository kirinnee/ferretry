import { afterEach, describe, expect, test } from 'bun:test';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { PluginIdSchema, type KernelPorts, type RootHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, type TestHost } from '@ferretry/kernel/testing';
import { emptyChildEnvironment, fenced, ferretId, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { err } from '@ferretry/std';
import { AcpHarnessEntrySchema } from '../../contract/harness-entry.ts';
import { registryAcpHomes } from '../../daemon/adapters/harness-home.ts';
import { registryAcpProgram } from '../../daemon/adapters/harness-program.ts';
import { createAcpHarness } from '../../daemon/harness.ts';
import { launchRegistration } from '../../daemon/lib/registered-launch.ts';
import { registryAcpCommand } from '../../daemon/lib/harness-command.ts';
import { FERRET, type World, world } from '../support/world.ts';

const hosts: TestHost[] = [];
const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) {
    await w.runner.shutdown();
    await w.done();
  }
  for (const host of hosts.splice(0)) await host.stop();
});

async function kernel() {
  let captured: KernelPorts | undefined;
  const host = await testHost({
    plugins: [
      implementDaemon(
        definePlugin({
          id: 'acp',
          title: 'ACP test',
          version: '5.0.0',
          api: 5,
          core: false,
          kinds: [],
          permissions: { roots: ['agent-homes'], which: true },
        }),
        {
          build({ kernel }) {
            captured = kernel;
            return {};
          },
        },
      ),
    ],
    executables: ['/opt/agent', process.execPath, '/agent'],
    searchPath: '/opt',
  });
  hosts.push(host);
  if (captured === undefined) throw new Error('kernel not built');
  return captured;
}

describe('registry ACP home and program adapters', () => {
  test('prepares private per-harness homes and writes the complete instruction snapshot', async () => {
    const k = await kernel();
    const homes = registryAcpHomes(k, 'new-agent');
    const home = await homes.homeFor(FERRET);
    const spec: LaunchSpec = {
      ...sampleLaunchSpec('new-agent'),
      ferret: FERRET,
      home,
      instructions: [{ id: 'base', plugin: PluginIdSchema.parse('acp'), when: {}, text: 'base instructions' }],
      parts: [{ kind: 'instruction' as const, id: 'extra', text: 'extra instructions' }],
    };
    const result = await homes.prepareHome(spec);
    expect(result.files).toEqual([fenced(`${home}/AGENTS.md`)]);
    const root = k.roots.root('agent-homes', { ferret: FERRET, subfolder: `new-agent/${FERRET}` });
    const instruction = root.resolve('AGENTS.md');
    if (!instruction.ok) throw new Error('instruction not resolved');
    expect(await root.readText(instruction.value)).toBe('base instructions\n\nextra instructions\n');
    expect((await root.lstat(instruction.value))?.mode).toBe(0o600);
    expect(await registryAcpHomes(k, 'other-agent').homeFor(FERRET)).not.toBe(home);
    await expect(homes.prepareHome({ ...spec, home: fenced('/foreign/home') } as never)).rejects.toThrow(
      'private home',
    );
    await homes.prepareHome({ ...spec, instructions: [], parts: [] });
    expect(await root.readText(instruction.value)).toBe('\n');
  });

  test('a root that cannot resolve a home refuses', async () => {
    const broken = {
      roots: { root: () => ({ resolve: () => err('outside') }) as unknown as RootHandle },
    } as unknown as KernelPorts;
    await expect(registryAcpHomes(broken, 'new-agent').homeFor(FERRET)).rejects.toThrow('could not be placed');
  });

  test('resolves names and exact absolute paths, and never substitutes another copy for a missing explicit path', async () => {
    const k = await kernel();
    expect(await registryAcpProgram(k.paths, 'agent')).toBe('/opt/agent');
    expect(await registryAcpProgram(k.paths, '/opt/agent')).toBe('/opt/agent');
    expect(await registryAcpProgram(k.paths, '/agent')).toBe('/agent');
    expect(await registryAcpProgram(k.paths, '/missing/agent')).toBeUndefined();
    expect(await registryAcpProgram(k.paths, 'missing')).toBeUndefined();
  });
});

describe('a registry command speaking real ACP over stdio', () => {
  test('the generic factory starts, prompts, reads the reply, resumes, and stops a fake agent without adapter code', async () => {
    const k = await kernel();
    const w = await world();
    worlds.push(w);
    const input = AcpHarnessEntrySchema.parse({
      key: 'registry-agent',
      title: 'Registry Agent',
      version: '1.0.0',
      command: [
        process.execPath,
        new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname,
        '--registry-stdio',
      ],
    });
    const subject = createAcpHarness(
      input,
      k,
      () => w.runner,
      w.runner,
      () => true,
    );
    const wire = await w.spec({
      prompts: [
        [
          {
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'hello registry' },
            },
          },
          { end: 'end_turn' },
        ],
      ],
    });
    const spec = {
      ...sampleLaunchSpec(`acp:${input.key}`),
      ferret: FERRET,
      folder: wire.cwd,
      home: await subject.homeFor(FERRET),
    };
    expect(await subject.discover()).toMatchObject({ found: true, binary: process.execPath });
    const started = await subject.start(spec, w.runner, emptyChildEnvironment());
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error(w.logLines());
    expect(await subject.inject?.(FERRET, 'hello')).toBe('handed');
    const { until } = await import('../support/world.ts');
    await until(async () => (await subject.transcript.read(FERRET)).some(entry => entry.text === 'hello registry'));
    await subject.stop(FERRET, started.value.running.handle, w.runner, 'now');
    const resumed = await subject.resume(spec, w.runner, emptyChildEnvironment(), 'sess-1');
    expect(resumed.ok).toBe(true);
    expect(await w.methods()).toContain('session/resume');
    if (resumed.ok) await subject.stop(FERRET, resumed.value.running.handle, w.runner, 'now');
  });

  test('removing one ferret registration leaves another ferret on the same harness untouched', async () => {
    const w = await world();
    worlds.push(w);
    const other = ferretId('f-acp-other');
    const resolved = [
      process.execPath,
      new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname,
      '--new-stdio',
    ] as [string, ...string[]];
    const command = registryAcpCommand('/private', resolved);
    const mine = { ...(await w.spec()), harness: 'acp:fake-acp', command };
    const theirs = { ...(await w.spec({}, {}, undefined, other)), harness: 'acp:fake-acp', command };
    w.runner.registerLaunch(
      launchRegistration(
        { harness: 'acp:fake-acp', ferret: FERRET, home: fenced('/private'), folder: mine.cwd },
        resolved,
        mine.env,
      ),
      () => true,
    );
    w.runner.registerLaunch(
      launchRegistration(
        { harness: 'acp:fake-acp', ferret: other, home: fenced('/private'), folder: theirs.cwd },
        resolved,
        theirs.env,
      ),
      () => true,
    );
    w.runner.unregisterLaunch('acp:fake-acp', FERRET);
    expect((await w.runner.start(mine)).ok).toBe(false);
    const started = await w.runner.start(theirs);
    expect(started.ok).toBe(true);
    if (started.ok) await w.runner.stop(started.value.handle, 'now');
  });

  test('registration is exact and scoped; replacing or removing it revokes previous argv', async () => {
    const w = await world();
    worlds.push(w);
    const spec = await w.spec();
    const resolved = [
      process.execPath,
      new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname,
      '--new-stdio',
    ] as [string, ...string[]];
    const command = registryAcpCommand('/private', resolved);
    const registered = { ...spec, harness: 'acp:fake-acp' };
    expect((await w.runner.start({ ...registered, command })).ok).toBe(false);
    w.runner.registerLaunch(
      launchRegistration(
        { harness: 'acp:fake-acp', ferret: FERRET, home: fenced('/private'), folder: spec.cwd },
        resolved,
        spec.env,
      ),
      () => true,
    );
    expect((await w.runner.start({ ...registered, command: [...command, '--extra'] })).ok).toBe(false);
    expect((await w.runner.start({ ...registered, command, harness: 'other-agent' })).ok).toBe(false);
    expect((await w.runner.start({ ...registered, command, harness: undefined })).ok).toBe(false);
    expect((await w.runner.start({ ...registered, command: ['env', 'UNDECLARED=yes', ...resolved] })).ok).toBe(false);
    const started = await w.runner.start({ ...registered, command });
    expect(started.ok).toBe(true);
    if (started.ok) await w.runner.stop(started.value.handle, 'now');
    w.runner.registerLaunch(
      launchRegistration(
        { harness: 'acp:fake-acp', ferret: FERRET, home: fenced('/private'), folder: spec.cwd },
        [resolved[0], ...resolved.slice(1, 2), '--newer-stdio'],
        spec.env,
      ),
      () => true,
    );
    expect((await w.runner.start({ ...registered, command })).ok).toBe(false);
    w.runner.unregisterLaunch('acp:fake-acp', FERRET);
    expect((await w.runner.start({ ...registered, command })).ok).toBe(false);
    expect(() =>
      w.runner.registerLaunch(
        launchRegistration(
          { harness: 'acp:fake-acp', ferret: FERRET, home: fenced('/private'), folder: spec.cwd },
          ['relative'],
          spec.env,
        ),
        () => true,
      ),
    ).toThrow();
    expect(registryAcpCommand('/home/private', resolved)[0]).toBe('env');
  });
});
