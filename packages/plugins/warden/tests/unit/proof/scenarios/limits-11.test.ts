import { expect } from 'bun:test';
import { mcpWrapperUrl } from '@ferretry/plugin-mcp/contract';
import { ProofWrapperLauncher } from '../../../support/mcp-wrapper.ts';
import { wardenAsks } from '../../../support/asks.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

proofScenario('limits-11', 'MCP token expires', () => {
  proofTest(
    'should keep calling through the same real wrapper after the provider expires its token, with no owner ask',
    async () => {
      const sink = new OwnerSink();
      const { asks } = wardenAsks();
      const tokens = [crypto.randomUUID(), crypto.randomUUID()];
      let generation = 0;
      const accepted: number[] = [];
      const upstream = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: request => {
          if (request.headers.get('authorization') !== `Bearer ${tokens[generation]}`)
            return new Response('expired', { status: 401 });
          accepted.push(generation);
          return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
        },
      });
      const launcher = new ProofWrapperLauncher();
      let ready!: (port: number) => void;
      const listening = new Promise<number>(resolve => {
        ready = resolve;
      });
      const credential = 'q'.repeat(43);
      let renews = 0;
      const wrapper = launcher.start(event => {
        if (event.type === 'ready') ready(event.port);
        else {
          renews += 1;
          wrapper.send({ type: 'token', token: tokens[generation]! });
        }
      });
      try {
        wrapper.send({
          type: 'configure',
          upstream: `http://127.0.0.1:${upstream.port}/mcp`,
          host: '127.0.0.1',
          port: 0,
        });
        const port = await listening;
        wrapper.send({ type: 'grant', credential });
        wrapper.send({ type: 'token', token: tokens[0]! });
        const call = async () =>
          await fetch(mcpWrapperUrl('127.0.0.1', port, credential), {
            method: 'POST',
            body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
            headers: { 'content-type': 'application/json' },
          });
        expect((await call()).status).toBe(200);
        // The fake provider expires token 0 while the same ferret and wrapper remain up.
        generation = 1;
        const next = await call();
        expect(next.status).toBe(200);
        expect(await next.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
        expect(accepted).toEqual([0, 1]);
        expect(renews).toBe(1);
      } finally {
        await launcher.close();
        upstream.stop(true);
      }
      await sink.fromAsks(asks);
      expectOwnerHeard(sink, none());
    },
  );
});
