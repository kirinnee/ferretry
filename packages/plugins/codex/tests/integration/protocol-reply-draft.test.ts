import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunSpec } from '@ferretry/core-ferrets/contract';
import { FakeAppServer, fakeProxy } from '../support/fake-app-server.ts';
import { registeredCodex } from '../support/registered.ts';

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = AbortSignal.timeout(10_000);
  while (!(await predicate())) {
    deadline.throwIfAborted();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

test('production wiring joins only the proved launch thread, streams drafts and releases its proxy on daemon stop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-draft-'));
  const server = await FakeAppServer.start(join(dir, 'app.sock'));
  const proxy = fakeProxy(server);
  const box = registeredCodex(proxy.port.start);
  const threadId = 'native-proved';
  server.addThread(threadId);
  server.addThread('tui-side-thread', { side: true });
  try {
    box.channel('protocol');
    const harness = box.build();
    const spec = { ...box.spec(), runtime: 'runtime' };
    await harness.start(spec, box.runner, {} as RunSpec['env']);
    // The launch's marker proves the native thread; merely having a loaded side thread proves nothing.
    box.files.set(
      `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`,
      JSON.stringify({
        timestamp: '2026-10-20T09:00:00.000Z',
        type: 'session_meta',
        payload: {
          id: threadId,
          cwd: '/work/project',
          runtime_workspace_roots: [`${spec.home}/codex-correlation/unreachable`],
        },
      }) + '\n',
    );
    const signal = new AbortController().signal;
    expect(await harness.replyDraft!(spec.ferret, signal)).toBeUndefined();
    await until(() => server.resumed.includes(threadId));
    expect(server.resumed).not.toContain('tui-side-thread');
    // Wait until resume/snapshot has been consumed, then drive each observable state on the actual link.
    await until(
      () => proxy.proxies.length === 1 && server.received.some(message => message.method === 'thread/resume'),
    );
    server.notify('turn/started', { threadId, turn: { id: 'turn-1', status: 'inProgress', items: [], error: null } });
    server.notify('item/started', {
      threadId,
      turnId: 'turn-1',
      item: { id: 'item-1', type: 'agentMessage', text: '' },
    });
    server.notify('item/agentMessage/delta', { threadId, turnId: 'turn-1', itemId: 'item-1', delta: 'Hello' });
    await until(async () => (await harness.replyDraft!(spec.ferret, signal))?.text === 'Hello');
    expect(await harness.replyDraft!(spec.ferret, signal)).toEqual({
      id: `${threadId}:item-1`,
      turn: 'turn-1',
      text: 'Hello',
    });
    box.streaming(false);
    expect(await harness.replyDraft!(spec.ferret, signal)).toBeUndefined();
    box.streaming(true);
    server.notify('item/completed', {
      threadId,
      turnId: 'turn-1',
      item: { id: 'item-1', type: 'agentMessage', text: 'Hello whole' },
    });
    await until(async () => (await harness.replyDraft!(spec.ferret, signal)) === undefined);
    await box.stopDaemon();
    await until(() => server.clients === 0);
    expect(server.connections).toBe(1);
  } finally {
    await box.stopDaemon();
    box.cleanup();
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);
