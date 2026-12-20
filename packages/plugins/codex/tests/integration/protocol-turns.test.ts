import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAppServerLink } from '../../daemon/adapters/app-server-link.ts';
import { sendProtocol } from '../../daemon/harness/parts/inject.ts';
import { stopProtocol } from '../../daemon/harness/parts/stop.ts';
import { emptyView, reduce, threadView } from '../../daemon/lib/app-server/view.ts';
import { FakeAppServer, fakeProxy } from '../support/fake-app-server.ts';
import { realClock } from '../support/ports.ts';

test('shared protocol: server busy proof keeps sends queued; other refusals require deletion before fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fy-p7-'));
  const server = await FakeAppServer.start(join(dir, 'app.sock'));
  server.addThread('thread-main');
  server.addThread('side-thread', { side: true });
  server.refusing.set('thread/queue/start', { code: -32600, message: 'thread already has an active or pending turn' });
  const link = new CodexAppServerLink({
    spawn: fakeProxy(server).port,
    clock: realClock(),
    binary: '/fake/codex',
    socketPath: server.path,
    threadId: 'thread-main',
    clientName: 'p7',
    clientVersion: '0',
  });
  let view = emptyView;
  const events = link.events();
  const reading = (async () => {
    for await (const event of events) view = reduce(view, event);
  })();
  const until = async (condition: () => boolean): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() >= deadline) throw new Error('shared thread event did not arrive');
      await Bun.sleep(1);
    }
  };
  try {
    link.start();
    await until(() => link.state === 'ready' && threadView(view, 'thread-main')?.status === 'idle');
    const thread = { threadId: 'thread-main', link, view: () => view };
    expect(await sendProtocol(thread, { text: 'first' })).toEqual({ kind: 'queued', submissionId: 'queued-1' });
    server.notify('turn/started', { threadId: 'thread-main', turn: { id: 'turn-1', status: 'inProgress' } });
    await until(() => threadView(view, 'thread-main')?.activeTurnId === 'turn-1');
    server.refusing.set('thread/queue/start', {
      code: -32600,
      message: 'thread already has an active or pending turn',
    });
    expect(await sendProtocol(thread, { text: 'next', expectedTurnId: 'turn-1' })).toEqual({
      kind: 'queued',
      submissionId: 'queued-1',
    });
    const before = server.received.length;
    expect(await sendProtocol(thread, { text: 'stale', expectedTurnId: 'turn-old' })).toMatchObject({
      kind: 'unavailable',
    });
    expect(await stopProtocol(thread, 'turn-old')).toMatchObject({ kind: 'unavailable' });
    expect(server.received.length).toBe(before);
    server.refusing.set('turn/interrupt', { code: -32600, message: 'active turn changed' });
    expect(await stopProtocol(thread, 'turn-1')).toEqual({ kind: 'unavailable', reason: 'refused' });
    server.refusing.delete('turn/interrupt');
    expect(await stopProtocol(thread, 'turn-1')).toEqual({ kind: 'interrupted', turnId: 'turn-1' });
    const requests = server.received.filter(message =>
      ['turn/start', 'thread/queue/add', 'thread/queue/start', 'turn/interrupt'].includes(message.method ?? ''),
    );
    expect(requests.map(request => request.method)).toEqual([
      'thread/queue/add',
      'thread/queue/start',
      'thread/queue/add',
      'thread/queue/start',
      'turn/interrupt',
      'turn/interrupt',
    ]);
    expect(requests.every(request => (request.params as { threadId: string }).threadId === 'thread-main')).toBe(true);
    expect(server.received.at(-1)?.params).toEqual({ threadId: 'thread-main', turnId: 'turn-1' });
    expect(server.handshakes[0]).toMatchObject({ capabilities: { experimentalApi: true } });
    server.refusing.set('thread/queue/start', { code: -32601, message: 'start not supported' });
    // This older fake does not implement delete; lack of positive proof must suppress a typed retry.
    expect(await sendProtocol(thread, { text: 'typed fallback' })).toEqual({
      kind: 'unavailable',
      reason: 'unconfirmed',
    });
    expect(server.received.at(-1)).toMatchObject({
      method: 'thread/queue/delete',
      params: { threadId: 'thread-main', queuedSubmissionId: 'queued-1' },
    });
  } finally {
    await link.stop();
    await reading;
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
