import { expect } from 'bun:test';
import type { LaunchPart, LaunchSpec, MoveOptions } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import type { JobSpec } from '@ferretry/kernel/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { McpFerretsBehind, mcpOAuthSecretNames } from '@ferretry/plugin-mcp/contract';
import { ok } from '@ferretry/std';
import daemon from '../../../../daemon/index.ts';
import manifest from '../../../../manifest.ts';
import { McpLaunchParts } from '../../../../../mcp/daemon/lib/launch-parts.ts';
import { McpWrappers } from '../../../../../mcp/daemon/lib/wrapper/directory.ts';
import { FakeClock } from '../../../../../mcp/tests/support/wrapper-fakes.ts';
import { ProofWrapperLauncher } from '../../../support/mcp-wrapper.ts';
import { fakeKernel, wardenConfig } from '../../../support/kernel.ts';
import { wardenAsks } from '../../../support/asks.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

proofScenario('limits-12', 'Older ferrets miss sign-in', () => {
  proofTest(
    'should call the newly signed-in server after one quiet moment through the daemon subscriber, asking nobody',
    async () => {
      const sink = new OwnerSink();
      const { asks } = wardenAsks();
      const fake = fakeKernel({ config: wardenConfig({ enabled: true }), start: '2026-12-20T20:00:00.000Z' });
      const ferrets = new FakeFerrets();
      const id = ferretId('f1');
      ferrets.add({
        id,
        mode: 'auto',
        state: 'working',
        runtime: 'claude-a',
        model: 'claude-opus-5-5',
        effort: 'high',
      });
      ferrets.setPrompt(id, { turnState: 'your-turn', turnStateAt: '2026-12-20T20:00:00.000Z' });
      const token = crypto.randomUUID();
      let calls = 0;
      const upstream = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: request => {
          if (request.headers.get('authorization') !== `Bearer ${token}`) return new Response('no', { status: 401 });
          calls += 1;
          return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
        },
      });
      const url = `http://127.0.0.1:${upstream.port}/mcp`;
      const names = mcpOAuthSecretNames('linear', url);
      let signedIn = false;
      const launcher = new ProofWrapperLauncher();
      const wrappers = new McpWrappers({
        launcher,
        clock: new FakeClock(),
        address: () => ({ host: '127.0.0.1', port: 0 }),
        credential: () => 'c'.repeat(43),
        tokens: () => ({ current: async () => ({ token }), renew: async () => undefined }),
      });
      const launch = new McpLaunchParts({
        client: 'fy',
        items: () => new Map([['linear', { url, auth: 'oauth' as const }]]),
        held: async () => new Set(signedIn ? [names.access] : []),
        renewal: { refreshForLaunch: async () => {} },
        mcpFormat: () => 'json',
        layered: async () => new Set(['linear']),
        wrappers,
      });
      const spec = {
        ferret: id,
        runtime: 'claude-a',
        harness: 'claude-code',
        folder: '/work/app',
        home: '/homes/f1',
        name: 'one',
        role: 'lead',
        instructions: [],
      } as unknown as Omit<LaunchSpec, 'parts'>;
      let parts: readonly LaunchPart[] = await launch.parts(spec);
      expect(parts.some(part => part.kind === 'mcp' && part.name === 'linear')).toBe(false);
      const moves: MoveOptions[] = [];
      Object.assign(ferrets, {
        move: async (_id: string, runtime: string, options: MoveOptions) => {
          expect(runtime).toBe('claude-a');
          moves.push(options);
          parts = await launch.parts(spec);
          return ok((await ferrets.get(id))!);
        },
      });
      let arm!: JobSpec['run'];
      const built = daemon.build!({
        kernel: {
          ...fake.kernel,
          jobs: {
            ...fake.kernel.jobs,
            add: (job: JobSpec) => {
              if (job.id === 'warden-arm') arm = job.run;
            },
          },
        },
        needs: { ferrets, conversation: fakeConversation(), asks },
        uses: new Proxy(
          {},
          {
            get: (_target, key) => ({
              current: () =>
                key === 'accounts'
                  ? { ownerHold: () => false }
                  : key === 'terminals'
                    ? fakeTerminals([], {})
                    : undefined,
            }),
          },
        ),
        hooks: { provider: () => undefined },
      } as unknown as DaemonContext<typeof manifest>);
      try {
        await arm(new AbortController().signal);
        signedIn = true;
        expect(manifest.data.subscribes).toContain(McpFerretsBehind);
        await built.subscribers!['mcp.ferrets-behind']!({
          server: 'linear',
          reason: 'signed-in',
          ferrets: [id],
        });
        await fake.clock.advance(10_000);
        await Bun.sleep(10);
        expect(moves).toHaveLength(0);
        ferrets.add({ ...(await ferrets.get(id))!, state: 'idle' });
        await fake.clock.advance(10_000);
        for (let step = 0; step < 100 && parts.every(part => part.kind !== 'mcp'); step++) await Bun.sleep(5);
        expect(moves).toHaveLength(1);
        const server = parts.find(part => part.kind === 'mcp' && part.name === 'linear');
        expect(server?.kind).toBe('mcp');
        if (server?.kind !== 'mcp') throw new Error('the new launch has no MCP server');
        const address = (server.config as { url: string }).url;
        expect((await fetch(address, { method: 'POST', body: '{}' })).status).toBe(200);
        expect(calls).toBe(1);
      } finally {
        wrappers.stopAll();
        await launcher.close();
        upstream.stop(true);
      }
      await sink.fromAsks(asks, [`ferret:${id}`]);
      expectOwnerHeard(sink, none());
    },
  );
});
