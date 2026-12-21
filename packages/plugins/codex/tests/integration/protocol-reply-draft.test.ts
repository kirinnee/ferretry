import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerHandle, RunSpec } from '@ferretry/core-ferrets/contract';
import type { CodexHarness } from '../../daemon/adapters/codex-harness.ts';
import { FakeAppServer, fakeProxy } from '../support/fake-app-server.ts';
import { registeredCodex } from '../support/registered.ts';
import { realClock } from '../support/ports.ts';

async function until(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = AbortSignal.timeout(10_000);
  while (!(await predicate())) {
    deadline.throwIfAborted();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

test('a refused protocol attachment bounds each draft read while the shared connection retries and later recovers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-draft-refused-'));
  const server = await FakeAppServer.start(join(dir, 'app.sock'));
  const proxy = fakeProxy(server);
  const box = registeredCodex(proxy.port.start, realClock());
  const threadId = 'native-refused';
  server.addThread(threadId);
  server.refusing.set('thread/resume', { code: -32600, message: 'rollout not ready' });
  try {
    box.channel('protocol');
    const harness = box.build();
    const spec = { ...box.spec(), runtime: 'runtime' };
    await harness.start(spec, box.runner, {} as RunSpec['env']);
    box.files.set(
      `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`,
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: threadId,
          cwd: spec.folder,
          runtime_workspace_roots: [`${spec.home}/codex-correlation/unreachable`],
        },
      }) + '\n',
    );
    const signal = new AbortController().signal;
    let settled = false;
    const reading = harness.replyDraft!(spec.ferret, signal).then(draft => {
      settled = true;
      return draft;
    });
    // A deadline guards the regression itself; it does not abort the reader or stop the shared link.
    const deadline = AbortSignal.timeout(2_000);
    while (!settled && !deadline.aborted) await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(true);
    expect(await reading).toBeUndefined();
    expect(proxy.proxies.length).toBeGreaterThan(1);

    server.refusing.delete('thread/resume');
    await until(() => server.resumed.includes(threadId));
    server.notify('turn/started', { threadId, turn: { id: 'recovered-turn', status: 'inProgress' } });
    server.notify('item/started', {
      threadId,
      turnId: 'recovered-turn',
      item: { id: 'recovered-item', type: 'agentMessage', text: '' },
    });
    server.notify('item/agentMessage/delta', {
      threadId,
      turnId: 'recovered-turn',
      itemId: 'recovered-item',
      delta: 'recovered reply',
    });
    await until(async () => (await harness.replyDraft!(spec.ferret, signal))?.text === 'recovered reply');
  } finally {
    await box.stopDaemon();
    box.cleanup();
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);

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

test('cold daemon recovery attaches a live launch but refuses its stopped record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'codex-draft-recover-'));
  const server = await FakeAppServer.start(join(dir, 'app.sock'));
  const proxy = fakeProxy(server);
  const box = registeredCodex(proxy.port.start);
  const threadId = 'native-recovered';
  server.addThread(threadId);
  try {
    box.channel('protocol');
    const spec = { ...box.spec(), runtime: 'runtime' };
    await box.build().start(spec, box.runner, {} as RunSpec['env']);
    box.files.set(
      `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`,
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: threadId,
          cwd: spec.folder,
          runtime_workspace_roots: [`${spec.home}/codex-correlation/unreachable`],
        },
      }) + '\n',
    );
    await box.stopDaemon();
    const signal = new AbortController().signal;
    await box.build().replyDraft!(spec.ferret, signal);
    await until(() => server.resumed.includes(threadId));
    expect(proxy.proxies).toHaveLength(1);
    await box.stopDaemon();
    await until(() => server.clients === 0);
    box.live(false);
    expect(await box.build().replyDraft!(spec.ferret, signal)).toBeUndefined();
    expect(proxy.proxies).toHaveLength(1);
  } finally {
    await box.stopDaemon();
    box.cleanup();
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);

test.each(['stop', 'credential'] as const)(
  '%s fences late draft reads, including cold recovery; a Normal resume never reattaches protocol',
  async how => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-draft-release-'));
    const server = await FakeAppServer.start(join(dir, 'app.sock'));
    const proxy = fakeProxy(server);
    const box = registeredCodex(proxy.port.start);
    const threadId = 'resumed-native';
    server.addThread(threadId);
    try {
      box.channel('protocol');
      const harness = box.build() as CodexHarness;
      const spec = { ...box.spec(), runtime: 'runtime' };
      const started = await harness.start(spec, box.runner, {} as RunSpec['env']);
      expect(started.ok).toBe(true);
      box.files.set(
        `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`,
        JSON.stringify({
          type: 'session_meta',
          payload: {
            id: threadId,
            cwd: spec.folder,
            runtime_workspace_roots: [`${spec.home}/codex-correlation/unreachable`],
          },
        }) + '\n',
      );
      const signal = new AbortController().signal;
      await harness.replyDraft!(spec.ferret, signal);
      await until(() => server.resumed.includes(threadId));
      if (how === 'stop') {
        box.live(false);
        await harness.stop(spec.ferret, '%1' as RunnerHandle, box.runner, 'now');
      } else {
        await harness.credentials.released(spec.ferret);
      }
      await until(() => server.clients === 0);
      for (let n = 0; n < 3; n++) expect(await harness.replyDraft!(spec.ferret, signal)).toBeUndefined();
      expect(proxy.proxies).toHaveLength(1);

      // A fresh daemon has no in-memory fence: persisted liveness must still reject the stopped launch.
      box.live(false);
      const recovered = box.build();
      expect(await recovered.replyDraft!(spec.ferret, signal)).toBeUndefined();
      expect(proxy.proxies).toHaveLength(1);
      box.live(true);
      await harness.resume(spec, box.runner, {} as RunSpec['env'], threadId);
      expect(box.commands.at(-1)?.command).not.toContain('--remote');
      expect(await harness.replyDraft!(spec.ferret, signal)).toBeUndefined();
      expect(proxy.proxies).toHaveLength(1);
      expect(server.resumed).toHaveLength(1);
      await box.stopDaemon();
      await until(() => server.clients === 0);
    } finally {
      await box.stopDaemon();
      box.cleanup();
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
  15_000,
);

test.each(['stop', 'credential'] as const)(
  '%s cancels a draft attachment still proving its launch and fences concurrent readers',
  async how => {
    const dir = await mkdtemp(join(tmpdir(), 'codex-draft-flight-'));
    const server = await FakeAppServer.start(join(dir, 'app.sock'));
    const proxy = fakeProxy(server);
    const box = registeredCodex(proxy.port.start);
    const threadId = 'native-in-flight';
    server.addThread(threadId);
    let held: ReturnType<typeof box.holdNextRead> | undefined;
    try {
      box.channel('protocol');
      const harness = box.build() as CodexHarness;
      const spec = { ...box.spec(), runtime: 'runtime' };
      await harness.start(spec, box.runner, {} as RunSpec['env']);
      box.files.set(
        `${spec.home}/sessions/2026/10/20/rollout-native.jsonl`,
        JSON.stringify({
          type: 'session_meta',
          payload: {
            id: threadId,
            cwd: spec.folder,
            runtime_workspace_roots: [`${spec.home}/codex-correlation/unreachable`],
          },
        }) + '\n',
      );
      held = box.holdNextRead();
      const signal = new AbortController().signal;
      const reading = harness.replyDraft!(spec.ferret, signal);
      await held.entered;
      const ending =
        how === 'stop'
          ? harness.stop(spec.ferret, '%1' as RunnerHandle, box.runner, 'now')
          : harness.credentials.released(spec.ferret);
      const late = harness.replyDraft!(spec.ferret, signal);
      held.release();
      await ending;
      expect(await reading).toBeUndefined();
      expect(await late).toBeUndefined();
      expect(await harness.replyDraft!(spec.ferret, signal)).toBeUndefined();
      expect(proxy.proxies).toHaveLength(0);
      await harness.resume(spec, box.runner, {} as RunSpec['env'], threadId);
      expect(box.commands.at(-1)?.command).not.toContain('--remote');
      expect(await harness.replyDraft!(spec.ferret, signal)).toBeUndefined();
      expect(proxy.proxies).toHaveLength(0);
    } finally {
      held?.release();
      await box.stopDaemon();
      box.cleanup();
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
  15_000,
);
