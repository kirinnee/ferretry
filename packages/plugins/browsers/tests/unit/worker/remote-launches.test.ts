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
    const subject = new RemoteLaunches({ after: () => () => {} });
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
    const subject = new RemoteLaunches({ after: () => () => {} });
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

test('retiring a launch before its open acknowledgment closes it immediately and keeps the identity until exit', async () => {
  // Arrange
  const subject = new RemoteLaunches({ after: () => () => {} });
  const program = process();
  const queued = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<void>();
  const first = subject.run('agent', async ticket => {
    ticket.inherit();
    ticket.track(program.running);
    queued.resolve();
    await ack.promise;
    await ticket.record(program.running);
  });
  // Act
  await queued.promise;
  subject.changed();
  expect(program.closed()).toBe(1);
  let replaced = false;
  const next = subject.run('agent', async () => {
    replaced = true;
  });
  ack.resolve();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  // Assert
  expect(replaced).toBe(false);
  program.end();
  await expect(first).rejects.toThrow('changed during this launch');
  await next;
  expect(replaced).toBe(true);
});

test('a worker that never confirms exit refuses replacement within the bounded wait', async () => {
  // Arrange
  let timeout!: () => void;
  let cancelled = 0;
  const subject = new RemoteLaunches({
    after: (_delay, run) => {
      timeout = run;
      return () => {
        cancelled++;
      };
    },
  });
  const old = process();
  await subject.run('agent', async ticket => ticket.track(old.running));
  let replaced = false;
  // Act
  const next = subject.run('agent', async () => {
    replaced = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  timeout();
  // Assert
  await expect(next).rejects.toThrow('has not confirmed exit');
  expect(replaced).toBe(false);
  expect(cancelled).toBe(1);
  old.end();
});

test('losing a link remains distinguishable and delegates replacement admission to the worker', async () => {
  // Arrange
  const subject = new RemoteLaunches({ after: () => () => {} });
  const ended = Promise.withResolvers<RemoteEnd>();
  const old = { ...process().running, ended: ended.promise };
  await subject.run('agent', async ticket => ticket.track(old));
  // Act: transport loss supplies no program-exit evidence.
  ended.resolve({ code: null, sentence: 'link lost', linkLost: true });
  await Promise.resolve();
  let opened = false;
  await subject.run('agent', async () => {
    opened = true;
  });
  // Assert: the new worker link's per-identity guard owns the final admission.
  expect(opened).toBe(true);
});
