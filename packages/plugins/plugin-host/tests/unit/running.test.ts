import { describe, expect, test } from 'bun:test';
import { RunningVersion } from '../../daemon/lib/running.ts';
import { FakeChannel, TestClock } from './support.ts';

const request = { method: 'GET', path: '/v1/x/y', query: '', headers: {} } as const;

describe('one running version', () => {
  test('is ready when the plugin says so', async () => {
    const running = new RunningVersion(new FakeChannel(), new TestClock());
    await running.ready();
    expect(running.running).toBe(true);
  });

  test('is not ready when it ends first, and says why', async () => {
    const channel = new FakeChannel();
    channel.autoReady = false;
    const running = new RunningVersion(channel, new TestClock());
    channel.end('exit 1');
    await expect(running.ready()).rejects.toThrow('ended before it was ready: exit 1');
    expect(running.running).toBe(false);
    expect(running.endedReason).toBe('exit 1');
    expect(await running.ended).toBe('exit 1');
  });

  test('is not ready when it says nothing in time', async () => {
    const channel = new FakeChannel();
    channel.autoReady = false;
    const clock = new TestClock();
    const running = new RunningVersion(channel, clock, { startMs: 5000, requestMs: 1000, stopMs: 100, logLines: 3 });
    const waiting = running.ready();
    clock.tick(5000);
    await expect(waiting).rejects.toThrow('did not say ready within 5 seconds');
  });

  test('scope preparation alone is not plugin readiness', async () => {
    const channel = new FakeChannel();
    channel.autoReady = false;
    const clock = new TestClock();
    const running = new RunningVersion(channel, clock, { startMs: 5000, requestMs: 1000, stopMs: 100, logLines: 3 });
    const waiting = running.ready();
    channel.emit({ t: 'prepared', cgroup: '0::/user.slice/example.scope\n' });
    clock.tick(5000);
    await expect(waiting).rejects.toThrow('did not say ready');
  });

  test('carries a request to the plugin and its answer back, with the headers it was given', async () => {
    const channel = new FakeChannel();
    const running = new RunningVersion(channel, new TestClock());
    await running.ready();
    const answer = running.request({ ...request, headers: { accept: 'x' }, body: 'hello' });
    channel.emit({ t: 'res', id: 1, status: 201, headers: { 'content-type': 'text/plain' }, body: 'made' });
    expect(await answer).toEqual({ status: 201, headers: { 'content-type': 'text/plain' }, body: 'made' });
    expect(channel.sent[0]).toEqual({
      t: 'req',
      id: 1,
      method: 'GET',
      path: '/v1/x/y',
      query: '',
      headers: { accept: 'x' },
      body: 'hello',
    });
  });

  test('answers two requests in either order, and ignores an answer nobody asked for', async () => {
    const channel = new FakeChannel();
    const running = new RunningVersion(channel, new TestClock());
    await running.ready();
    const first = running.request(request);
    const second = running.request(request);
    channel.emit({ t: 'res', id: 2, status: 202, headers: {}, body: '' });
    channel.emit({ t: 'res', id: 99, status: 200, headers: {}, body: '' });
    channel.emit({ t: 'res', id: 1, status: 201, headers: {}, body: '' });
    expect((await first).status).toBe(201);
    expect((await second).status).toBe(202);
  });

  test('a request that is not answered in time fails, and one on an ended plugin fails at once', async () => {
    const channel = new FakeChannel();
    const clock = new TestClock();
    const running = new RunningVersion(channel, clock, { startMs: 5000, requestMs: 1000, stopMs: 100, logLines: 3 });
    await running.ready();
    const slow = running.request(request);
    clock.tick(1000);
    await expect(slow).rejects.toThrow('did not answer within 1 seconds');
    const pending = running.request(request);
    channel.end('crashed');
    await expect(pending).rejects.toThrow('the plugin ended: crashed');
    await expect(running.request(request)).rejects.toThrow('the plugin ended: crashed');
  });

  test('keeps the last lines it wrote', async () => {
    const channel = new FakeChannel();
    const running = new RunningVersion(channel, new TestClock(), {
      startMs: 5000,
      requestMs: 1000,
      stopMs: 100,
      logLines: 3,
    });
    await running.ready();
    for (const line of ['a', 'b', 'c', 'd', 'e']) channel.emit({ t: 'log', line });
    expect(running.logs()).toEqual(['c', 'd', 'e']);
  });

  test('stop asks it to end and waits; a plugin that will not end is killed', async () => {
    const polite = new FakeChannel();
    const one = new RunningVersion(polite, new TestClock());
    await one.ready();
    await one.stop();
    expect(polite.sent.at(-1)).toEqual({ t: 'stop' });
    expect(polite.closedByHost).toBe(false);
    await one.stop();

    const stubborn = new FakeChannel();
    stubborn.autoStop = false;
    const clock = new TestClock();
    const two = new RunningVersion(stubborn, clock);
    await two.ready();
    const stopping = two.stop();
    clock.tick(3000);
    await stopping;
    expect(stubborn.closedByHost).toBe(true);
  });

  test('kill ends it at once', async () => {
    const channel = new FakeChannel();
    const running = new RunningVersion(channel, new TestClock());
    await running.ready();
    running.kill();
    expect(channel.closedByHost).toBe(true);
  });
});
