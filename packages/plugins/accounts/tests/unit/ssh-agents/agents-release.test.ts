import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import type { ChildHandle, Clock, SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import { AgentSupervisor } from '../../../daemon/lib/ssh-agents/agents.ts';
import { bareNames, tmpRunFolder } from '../../support/run-folder.ts';

const ID = 'pk-0000000000000077';
const folder = tmpRunFolder();
afterAll(() => folder.destroy());
const quiet = { warn: () => undefined };
const clock: Pick<Clock, 'sleep' | 'after'> = {
  after: () => () => undefined,
  sleep: delay => new Promise<void>(resolve => setTimeout(resolve, Math.min(Number(delay), 20))),
};
const result = (exitCode: number): SpawnResult => ({ exitCode, signal: null, stdout: '', stderr: '' });

/** An agent that ends only on the signals named (`SIGTERM`, `SIGKILL`); `[]` is one that never ends. */
function agent(endsOn: readonly string[], endsBadly = false) {
  const killed: string[] = [];
  const empty = () => new ReadableStream<Uint8Array>({ start: c => c.close() });
  let end: (code: number | null) => void = () => undefined;
  const exited = new Promise<number | null>((resolve, reject) => {
    end = endsBadly ? () => reject(new Error('the agent was lost')) : resolve;
  });
  const child: ChildHandle = {
    pid: 7,
    stdout: empty(),
    stderr: empty(),
    write: () => undefined,
    kill: signal => {
      killed.push(signal ?? 'SIGTERM');
      if (endsOn.includes(signal ?? 'SIGTERM')) end(0);
    },
    exited,
    pipes: [],
    closePipes: () => undefined,
  };
  const tools: Pick<SpawnPort, 'run' | 'start'> = {
    run: async (_program, args) => result(args[0] === '-l' ? 1 : 0),
    start: () => child,
  };
  return { tools, killed };
}

async function running(endsOn: readonly string[], endsBadly = false) {
  const made = agent(endsOn, endsBadly);
  const supervisor = new AgentSupervisor(made.tools, folder, clock, quiet, bareNames);
  await supervisor.socketFor(ID, async () => 'key');
  writeFileSync(`${folder.path}/${ID}.pub`, 'ssh-ed25519 AAAA\n');
  return { supervisor, killed: made.killed };
}

describe('release: the key is gone for good, so its agent ends and its public file goes', () => {
  test('an agent that ends on SIGTERM: one signal, the public file removed', async () => {
    const { supervisor, killed } = await running(['SIGTERM']);
    await supervisor.release(ID);
    expect(killed).toEqual(['SIGTERM']);
    expect(existsSync(`${folder.path}/${ID}.pub`)).toBe(false);
  });

  test('an agent that ignores SIGTERM is ended with SIGKILL', async () => {
    const { supervisor, killed } = await running(['SIGKILL']);
    await supervisor.release(ID);
    expect(killed).toEqual(['SIGTERM', 'SIGKILL']);
    expect(existsSync(`${folder.path}/${ID}.pub`)).toBe(false);
  });

  test('an agent that will not end at all is refused in words, and its public file stays', async () => {
    const { supervisor, killed } = await running([]);
    await expect(supervisor.release(ID)).rejects.toMatchObject({ status: 503, code: 'agent_unavailable' });
    expect(killed).toEqual(['SIGTERM', 'SIGKILL']);
    expect(existsSync(`${folder.path}/${ID}.pub`)).toBe(true);
  });

  test('an agent whose exit is reported as a failure still counts as gone', async () => {
    const { supervisor } = await running(['SIGTERM'], true);
    await supervisor.release(ID);
    expect(existsSync(`${folder.path}/${ID}.pub`)).toBe(false);
  });

  test('stopping an agent whose exit is reported as a failure leaves nothing pending', async () => {
    const { supervisor, killed } = await running(['SIGTERM'], true);
    supervisor.stop(ID);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(killed).toEqual(['SIGTERM']);
    await supervisor.release(ID);
  });

  test('an agent that is already stopping is waited for, then its public file goes', async () => {
    const { supervisor } = await running(['SIGTERM']);
    supervisor.stop(ID);
    await supervisor.release(ID);
    expect(existsSync(`${folder.path}/${ID}.pub`)).toBe(false);
  });

  test('an agent that is stopping and never ends is refused in words', async () => {
    const { supervisor } = await running([]);
    supervisor.stop(ID);
    await expect(supervisor.release(ID)).rejects.toMatchObject({ status: 503 });
  });

  test('a key that never had an agent only loses its public file', async () => {
    const supervisor = new AgentSupervisor(agent(['SIGTERM']).tools, folder, clock, quiet, bareNames);
    writeFileSync(`${folder.path}/pk-0000000000000099.pub`, 'ssh-ed25519 AAAA\n');
    await supervisor.release('pk-0000000000000099');
    expect(existsSync(`${folder.path}/pk-0000000000000099.pub`)).toBe(false);
  });
});
