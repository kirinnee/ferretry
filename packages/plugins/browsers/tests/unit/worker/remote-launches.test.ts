import { describe, expect, test } from 'bun:test';
import { RemoteLaunches } from '../../../daemon/worker/remote-launches.ts';
import type { RemoteProcess, RemoteEnd } from '@ferretry/plugin-remotes/contract';

function process() {
  const end = Promise.withResolvers<RemoteEnd>();
  let closed = 0;
  const running: RemoteProcess = {
    output: new ReadableStream(),
    write: () => undefined,
    close: () => {
      closed++;
    },
    ended: end.promise,
  };
  return { running, end: () => end.resolve({ code: 0, sentence: 'gone' }), closed: () => closed };
}
describe('daemon remote browser retirement', () => {
  test('replacement waits for the old program exit, not its stop request', async () => {
    // Arrange
    const subject = new RemoteLaunches();
    const old = process();
    await subject.run('agent', async ticket => {
      ticket.inherit();
      await ticket.record(old.running);
    });
    // Act
    subject.changed();
    let started = false;
    const next = subject.run('agent', async () => {
      started = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    // Assert
    expect(old.closed()).toBeGreaterThan(0);
    expect(started).toBe(false);
    old.end();
    await next;
    expect(started).toBe(true);
  });
  test('a change during an open retires the just-opened process and waits for exit', async () => {
    // Arrange
    const subject = new RemoteLaunches();
    const opened = process();
    const ready = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const launch = subject.run('agent', async ticket => {
      ticket.inherit();
      ready.resolve();
      await proceed.promise;
      expect(ticket.valid()).toBe(false);
      await ticket.record(opened.running);
    });
    // Act
    await ready.promise;
    subject.changed();
    proceed.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // Assert
    expect(opened.closed()).toBe(1);
    opened.end();
    await expect(launch).rejects.toThrow('changed during this launch');
  });
});
