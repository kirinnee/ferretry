import { expect, test } from 'bun:test';
import { NodeSessionBrowserLauncher } from '../../../daemon/worker/launcher.ts';
import { RemoteLaunches } from '../../../daemon/worker/remote-launches.ts';
import type { RemoteEnd, RemoteProcess } from '@ferretry/plugin-remotes/contract';

test('the production launcher registers unanswered processes so a switch change waits for their real exit', async () => {
  // Arrange
  const lifecycle = new RemoteLaunches({ after: () => () => {} });
  const queued = Promise.withResolvers<void>();
  const acknowledged = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<RemoteEnd>();
  let stops = 0;
  let opens = 0;
  const process: RemoteProcess = {
    output: new ReadableStream(),
    write: () => undefined,
    close: () => {
      stops++;
    },
    ended: exited.promise,
  };
  const subject = new NodeSessionBrowserLauncher(
    {} as never,
    () => {
      throw new Error('no local worker');
    },
    {} as never,
    {},
    async () => {
      throw new Error('a retired launch cannot attach');
    },
    {
      remoteLaunches: lifecycle,
      machine: () => 'worker',
      machineState: () => 'online',
      listenerProver: { holder: async () => undefined, prove: async () => ({ kind: 'absent' }) },
      remote: async (_machine, _launch, options) => {
        opens++;
        if (opens > 1) return { ok: false, sentence: 'replacement reached after exit' };
        options?.started?.(process);
        queued.resolve();
        await acknowledged.promise;
        return { ok: true, process };
      },
    },
  );
  const viewport = { width: 800, height: 600 };
  const first = subject.launch(viewport).then(
    () => 'started',
    error => (error as Error).message,
  );
  // Act
  await queued.promise;
  lifecycle.changed();
  // Assert: the stop does not wait for open acknowledgment.
  expect(stops).toBe(1);
  acknowledged.resolve();
  const next = subject.launch(viewport).then(
    () => 'started',
    error => (error as Error).message,
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(opens).toBe(1);
  exited.resolve({ code: 0, sentence: 'gone' });
  expect(await first).toContain('changed during this launch');
  expect(await next).toBe('replacement reached after exit');
});

test('an identity moved to another worker while the previous browser retires sends nothing to the worker it left', async () => {
  // Arrange
  const lifecycle = new RemoteLaunches({ after: () => () => {} });
  const acknowledged = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<RemoteEnd>();
  const process: RemoteProcess = {
    output: new ReadableStream(),
    write: () => undefined,
    close: () => undefined,
    ended: exited.promise,
  };
  let placement = 'former';
  const reached: string[] = [];
  const subject = new NodeSessionBrowserLauncher(
    {} as never,
    () => {
      throw new Error('no local worker');
    },
    {} as never,
    {},
    async () => {
      throw new Error('a refused launch cannot attach');
    },
    {
      remoteLaunches: lifecycle,
      machine: () => placement,
      machineState: () => 'online',
      listenerProver: { holder: async () => undefined, prove: async () => ({ kind: 'absent' }) },
      remote: async (machine, _launch, options) => {
        reached.push(machine);
        if (reached.length > 1) return { ok: false, sentence: `reached ${machine}` };
        options?.started?.(process);
        queued.resolve();
        await acknowledged.promise;
        return { ok: true, process };
      },
    },
  );
  const viewport = { width: 800, height: 600 };
  const first = subject.launch(viewport).then(
    () => 'started',
    error => (error as Error).message,
  );
  await queued.promise;
  lifecycle.changed();
  acknowledged.resolve();
  const waiting = subject.launch(viewport).then(
    () => 'started',
    error => (error as Error).message,
  );
  for (let i = 0; i < 10; i++) await Promise.resolve();
  // Act: the owner moves the identity while retirement is pending, then the previous browser exits.
  placement = 'current';
  exited.resolve({ code: 0, sentence: 'gone' });
  await first;
  // Assert: the machine the launch was named for is never reached again, so it gets no launch and no credential.
  expect(await waiting).toContain('moved to another machine');
  expect(reached).toEqual(['former']);
});

test('the final permit of a remote launch fails once the identity is no longer placed on that worker', async () => {
  // Arrange
  let placement = 'former';
  let permit: (() => boolean) | undefined;
  const subject = new NodeSessionBrowserLauncher(
    {} as never,
    () => {
      throw new Error('no local worker');
    },
    {} as never,
    {},
    async () => {
      throw new Error('never attaches');
    },
    {
      machine: () => placement,
      machineState: () => 'online',
      listenerProver: { holder: async () => undefined, prove: async () => ({ kind: 'absent' }) },
      remote: async (_machine, _launch, options) => {
        permit = options?.valid;
        return { ok: false, sentence: 'stop here' };
      },
    },
  );
  // Act
  await subject.launch({ width: 800, height: 600 }).catch(() => undefined);
  const before = permit?.();
  placement = 'current';
  // Assert
  expect(before).toBe(true);
  expect(permit?.()).toBe(false);
});
