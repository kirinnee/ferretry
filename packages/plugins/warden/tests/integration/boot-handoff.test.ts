import type { HostFactsPort } from '@ferretry/kernel/contract';
import { expect, test } from 'bun:test';
import {
  type FerretId,
  AutoResumeDecide,
  FerretHistoryFiles,
  FerretsPort,
  RuntimeStart,
  RUNTIME_START_KEY,
} from '@ferretry/core-ferrets/contract';
import { FakeHarness, FakeRunner } from '@ferretry/core-ferrets/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import type { RuntimesApi } from '@ferretry/plugin-runtimes/contract';
import {
  host,
  fakeLogins,
  fakeRuntimeStartAnswer,
} from '../../../../core/ferrets/tests/unit/daemon/ferrets/route-fixture.ts';
import { AUTO_RESUME_JOB } from '../../../../core/ferrets/daemon/modules/auto-resume.ts';
import manifest from '../../manifest.ts';
import { createWardenSubsystem, type WardenSubsystem } from '../../daemon/subsystem.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';
import { wardenAsks } from '../support/asks.ts';
import { credential, runtime, tool } from '../support/pack.ts';

async function runPass(h: TestHost) {
  let done = false;
  const pass = h.runJob(AUTO_RESUME_JOB).finally(() => {
    done = true;
  });
  for (let step = 0; step < 120 && !done; step++) {
    await Bun.sleep(2);
    await h.clock.advance(1000);
    await h.settle();
  }
  await pass;
}

for (const enabled of [true, false])
  test(`real core boot pass hands one recovery to ${enabled ? 'Warden' : 'core when Warden is off'}`, async () => {
    let subsystem: WardenSubsystem | undefined;
    const conversation = fakeConversation();
    let machineBoot = 'boot-1';
    const hostFacts = {
      platform: 'linux',
      cpus: 2,
      totalMemoryBytes: 1_000_000_000,
      procSystemFile: async (file: string) => {
        if (file !== 'sys/kernel/random/boot_id') throw new Error('unexpected machine fact');
        return machineBoot;
      },
    } as HostFactsPort;
    const runtimes = implementDaemon(
      definePlugin({
        id: 'runtimes',
        title: 'Runtimes',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        hooks: { takes: [{ hook: AutoResumeDecide }, { hook: RuntimeStart, key: RUNTIME_START_KEY }] },
      }),
      {
        build: () => ({
          hooks: {
            'auto-resume.decide': () => ({ allow: true }),
            'runtime.start:runtimes': fakeRuntimeStartAnswer,
          },
        }),
      },
    );
    const warden = implementDaemon(
      definePlugin({
        id: 'warden',
        title: 'Warden',
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        needs: { ferrets: FerretsPort },
        data: { state: manifest.data.state },
        privacy: manifest.privacy,
        hooks: { takes: [{ hook: AutoResumeDecide, priority: 100 }] },
      }),
      {
        build: ctx => {
          const fake = fakeKernel({ config: wardenConfig({ enabled }), start: ctx.kernel.clock.now() });
          const mounted = createWardenSubsystem({
            kernel: { ...fake.kernel, state: ctx.kernel.state, clock: ctx.kernel.clock },
            ferrets: ctx.needs.ferrets,
            conversation,
            asks: wardenAsks().asks,
            usage: () => undefined,
            board: () => undefined,
            accounts: () => ({ ownerHold: () => false }),
            runtimes: () =>
              ({
                autoResume: async () => true,
                catalog: async () => [runtime('claude-work', { credential: { id: 'fake-login', store: 'ferretry' } })],
                tools: async () => [tool('claude', true)],
                resolve: async () => ({ ok: true }),
              }) as unknown as RuntimesApi,
            logins: () => ({ list: async () => ({ logins: [credential('fake-login')] }) }),
          });
          subsystem = mounted;
          return { hooks: { 'auto-resume.decide': input => mounted.takeBootRecovery(input) } };
        },
      },
    );
    const runner = new FakeRunner();
    let h = await host([], {
      harness: new FakeHarness(),
      runner,
      hostFacts,
      plugins: [runtimes, warden, fakeLogins()],
    });
    try {
      const start = await h.request('POST', '/v1/ferrets', {
        body: { name: 'lost', folder: '/work/lost', runtime: 'claude-work' },
        headers: { 'x-fy-request-id': crypto.randomUUID() },
      });
      expect(start.status).toBe(201);
      const { id } = start.json<{ id: FerretId }>();
      conversation.setEvents(id, [
        { kind: 'tool-call', role: 'assistant', messageId: 'before', call: { id: 'before', name: 'Read', input: {} } },
        { kind: 'tool-result', role: 'tool', result: { callId: 'before', content: 'done', isError: false } },
        {
          kind: 'tool-call',
          role: 'assistant',
          messageId: 'cut',
          call: {
            id: 'cut',
            name: 'Bash',
            input: { command: 'bun run build --token canary-value\nprintf private-script-body' },
          },
        },
      ]);
      const launches = runner.starts;
      await h.settle();
      machineBoot = 'boot-2';
      runner.reboot();
      h = await h.restart();
      expect(await h.provided(FerretsPort, 'warden').bootId?.()).toBe('boot-2');
      await runPass(h);
      expect(runner.starts).toBe(launches + (enabled ? 0 : 1));
      await h.clock.advance(20_000);
      if (subsystem === undefined) throw new Error('Warden was not built');
      await subsystem.run(false);
      expect(runner.starts).toBe(launches + 1);
      const history = h.state('ferrets').raw(FerretHistoryFiles, id) ?? '';
      expect(history.split('\n').filter(line => line.includes('"type":"session.resumed"'))).toHaveLength(1);
      expect(history.includes('Ferretry started your terminal again')).toBe(enabled);
      const causes = await h.provided(FerretsPort, 'warden').causes?.(id);
      expect(causes?.kind).toBe('read');
      if (causes?.kind === 'read') expect(causes.causes.at(-1)?.actor.kind).toBe(enabled ? 'warden' : 'daemon');
      expect(history).not.toContain('canary-value');
      expect(history).not.toContain('private-script-body');
      expect(history).not.toContain('run build --token');
      expect(history.includes('A shell call to bun was open')).toBe(enabled);
      const turns = await (await h.provided(FerretsPort, 'warden').turns?.(id))?.list();
      if (enabled) expect(turns?.at(-1)?.text).toContain('A shell call to bun was open');
      expect(JSON.stringify(turns)).not.toContain('canary-value');
      h = await h.restart();
      await runPass(h);
      await h.clock.advance(20_000);
      await subsystem.run(false);
      expect(runner.starts).toBe(launches + 1);
    } finally {
      await h.stop();
    }
  });
