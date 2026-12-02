import { describe, expect, test } from 'bun:test';
import type { ChildHandle } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { AgentChild } from '../../daemon/adapters/child.ts';

/** A child handle that records every kill, and ends when the test says so. */
function stub() {
  const kills: string[] = [];
  let exit: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>(resolve => {
    exit = resolve;
  });
  const quiet = () => new ReadableStream<Uint8Array>({ start: () => undefined });
  const handle: ChildHandle = {
    pid: 4242,
    stdout: quiet(),
    stderr: quiet(),
    write: () => undefined,
    kill: signal => void kills.push(String(signal)),
    exited,
    pipes: [],
    closePipes: () => undefined,
  };
  const ended: (number | undefined)[] = [];
  const child = new AgentChild(
    handle,
    {
      request: () => undefined,
      notification: () => undefined,
      fault: () => undefined,
      exit: status => void ended.push(status),
    },
    { after: () => () => undefined },
  );
  return { child, kills, exit: (code: number | null) => exit(code), ended };
}

describe('a reaped child is retired (D1 review r2, finding 6)', () => {
  test('a live child is signalled; once reaped, kill reaches nothing, and the one group sweep happens once', async () => {
    const { child, kills, exit, ended } = stub();
    child.kill('SIGTERM');
    expect(kills).toEqual(['SIGTERM']);
    exit(0);
    await until(() => ended.length === 1);
    child.kill('SIGKILL');
    child.kill('SIGTERM');
    expect(kills).toEqual(['SIGTERM']);
    child.sweepGroup();
    child.sweepGroup();
    expect(kills).toEqual(['SIGTERM', 'SIGKILL']);
    expect(child.ended).toBe(true);
    expect(await child.call('x', {}, milliseconds(10))).toEqual({ ok: false, error: { kind: 'exited' } });
  });
});

const until = async (done: () => boolean): Promise<void> => {
  const end = Date.now() + 2_000;
  while (!done()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};
