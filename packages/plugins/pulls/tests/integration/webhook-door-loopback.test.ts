import { expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { KernelPorts, PublicDoorHandle } from '@ferretry/kernel/contract';
import { bootHost, realAdapters } from '@ferretry/kernel/host';
import { definePlugin, implementDaemon, route } from '@ferretry/kernel/manifest';
import { type HookRecord, type PokeRequest, WEBHOOK_ROUTE } from '../../contract/index.ts';
import { WebhookReceiver } from '../../daemon/features/webhook/receiver.ts';

const HOOK = 'c'.repeat(32);
const SECRET = 'loopback-secret';
const record: HookRecord = { hookId: HOOK, project: 'p1', owner: 'octo', repo: 'widgets', account: 'github-1' };

/**
 * The real public-door listener and dispatcher over loopback HTTP, with the plugin id `pulls` (so the kernel allow-list is
 * the one under test). The one signed route pokes; a stranger reaches nothing else.
 */
test('a signed delivery over the real public door pokes, and the door reaches nothing else', async () => {
  const home = await mkdtemp(`${tmpdir()}/fy-p16-door-`);
  const pokes: PokeRequest[] = [];
  const receiver = new WebhookReceiver({
    hookOf: async id => (id === HOOK ? record : undefined),
    secretOf: async id => (id === HOOK ? SECRET : undefined),
    poke: request => void pokes.push(request),
    nowMs: () => Date.now(),
  });
  let kernel: KernelPorts | undefined;
  const plugin = implementDaemon(
    definePlugin({
      id: 'pulls',
      title: 'Pulls fixture',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      permissions: { publicDoor: true },
      actions: {
        routes: [
          route(WEBHOOK_ROUTE, {
            door: 'public',
            minimum: 'none',
            caller: 'any',
            noStore: true,
            audit: { skip: 'fixture' },
            guard: { none: 'fixture' },
          }),
        ],
      },
    }),
    {
      build: context => {
        kernel = context.kernel;
        return { routes: { [WEBHOOK_ROUTE]: async call => await receiver.handle(call) } };
      },
    },
  );
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [plugin],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  let handle: PublicDoorHandle | undefined;
  try {
    if (kernel === undefined) throw new Error('not built');
    handle = await kernel.publicDoor.open({ port: 0 });
    const base = `http://127.0.0.1:${String(handle.port)}`;
    const body = JSON.stringify({ ref: 'refs/heads/main' });
    const sign = (secret: string): string => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const post = async (path: string, signature: string, event = 'push') =>
      await fetch(`${base}${path}`, {
        method: 'POST',
        body,
        headers: {
          'x-hub-signature-256': signature,
          'x-github-event': event,
          'x-github-delivery': crypto.randomUUID(),
        },
      });

    expect((await post(`/hooks/github?h=${HOOK}`, sign(SECRET))).status).toBe(204);
    expect(pokes).toEqual([{ project: 'p1', owner: 'octo', repo: 'widgets', branch: 'main', reason: 'other' }]);
    expect((await post(`/hooks/github?h=${HOOK}`, sign('wrong'))).status).toBe(401);
    expect((await post('/hooks/github', sign(SECRET))).status).toBe(401);
    expect(pokes).toHaveLength(1);
    // Nothing else is served: not the API, not the poke route, not a GET of the hook path.
    for (const path of ['/v1/pulls/poke', '/v1/pulls/watch', '/hooks/github/x', '/healthz'])
      expect((await post(path, sign(SECRET))).status).toBe(404);
    expect((await fetch(`${base}/hooks/github?h=${HOOK}`)).status).toBe(404);
    // An oversized body is refused by the listener's own cap.
    const big = await fetch(`${base}/hooks/github?h=${HOOK}`, {
      method: 'POST',
      body: 'x'.repeat(1024 * 1024 + 10),
      headers: { 'x-hub-signature-256': sign(SECRET), 'x-github-event': 'push' },
    });
    expect(big.status).toBe(413);
  } finally {
    await handle?.close();
    await outcome.host.stop();
    await rm(home, { recursive: true, force: true });
  }
});
