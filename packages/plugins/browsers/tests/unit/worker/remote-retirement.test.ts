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
