import { expect, test } from 'bun:test';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { HeldWriter } from '../../../../daemon/adapters/held-pipes/writer.ts';
import { hostSpawn } from '../support/host-spawn.ts';
const limits = { maxBytes: 100, maxMessages: 2, maxMessageBytes: 100 };
function worker(source: string, brokenWrite = false) {
  let child: ChildHandle;
  const spawn = {
    ...hostSpawn,
    start: () => {
      child = hostSpawn.start(process.execPath, ['--eval', source]);
      return brokenWrite
        ? {
            ...child,
            write: () => {
              throw new Error('closed input');
            },
          }
        : child;
    },
  } satisfies SpawnPort;
  const writer = new HeldWriter(spawn, 'unused', 'unused', limits, process.execPath);
  return { writer, child: () => child };
}
for (const output of ['unexpected\n', `${'x'.repeat(33)}\n`, 'ready\n999\n'])
  test('closes a worker with malformed drain evidence', async () => {
    const { writer, child } = worker(`process.stdout.write(${JSON.stringify(output)});setInterval(()=>{},1000)`);
    await writer.ready;
    await child().exited;
    expect(() => writer.send('x')).toThrow('gone');
    writer.close();
  });
test('never accepts a send before the worker has acquired its lock', async () => {
  const { writer, child } = worker('setInterval(()=>{},1000)');
  expect(() => writer.send('x')).toThrow('writer-busy');
  writer.close();
  expect(await writer.ready).toBe(false);
  await child().exited;
});
test('a failed input write becomes in doubt and the worker is reaped', async () => {
  const { writer, child } = worker('console.log("ready");setInterval(()=>{},1000)', true);
  expect(await writer.ready).toBe(true);
  expect(() => writer.send(new Uint8Array([1]))).toThrow('gone');
  await child().exited;
});
