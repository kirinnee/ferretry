import { describe, expect, test } from 'bun:test';
import { GrantAgents } from '../../../daemon/lib/ssh-keys/grant-agents.ts';
import type { SshGrantLease } from '../../../daemon/lib/ssh-keys/grants.ts';
import { aHostKey } from './world.ts';

const lease: SshGrantLease = {
  id: 'grant-a',
  ferret: 'ferret-a',
  account: 'DEPLOY',
  server: 'ss_00000001',
  expiresAt: 10_000,
};
const server = { id: 'ss_00000001', host: 'box.example', user: 'deploy', hostKeys: [aHostKey()] } as const;

function world() {
  let now = 0;
  let pid = 10;
  const stopped: number[] = [];
  const starts: unknown[] = [];
  const loads: unknown[] = [];
  const audits: unknown[] = [];
  const timers: Array<() => void> = [];
  const removed: string[] = [];
  const exits = new Map<number, (code: number) => void>();
  const streams = new Map<number, ReadableStreamDefaultController<Uint8Array>>();
  const agents = new GrantAgents({
    markerKnown: async () => true,
    spawn: {
      start: (program, args) => {
        const id = pid++;
        starts.push({ program, args });
        return {
          pid: id,
          stdout: new ReadableStream({ start: c => c.close() }),
          stderr: new ReadableStream({ start: c => streams.set(id, c) }),
          exited: new Promise<number>(resolve => exits.set(id, resolve)),
          kill: () => {
            stopped.push(id);
            streams.get(id)?.close();
            exits.get(id)?.(0);
          },
        } as never;
      },
    },
    program: async () => '/usr/bin/ssh-agent',
    createFolder: async () => {
      const path = `/run/grant-${String(pid)}`;
      return { path, publish: async () => undefined, destroy: async () => void removed.push(path) };
    },
    load: async (path, childPid, read, restriction) => {
      loads.push({ path, childPid, restriction });
      expect(await read()).toBe('private');
    },
    clock: {
      nowMs: () => now,
      after: (_ms, callback) => {
        timers.push(callback);
        return () => undefined;
      },
    },
    audit: async event => void audits.push(event),
  });
  return {
    agents,
    stopped,
    starts,
    loads,
    audits,
    timers,
    removed,
    streams,
    advance: () => {
      now = 10_001;
      for (const fire of timers) fire();
    },
  };
}

const get = (w: ReturnType<typeof world>, grant = lease) =>
  w.agents.forGrant(grant, server, 'ssh-ed25519 public', async () => 'private');

describe('one destination-constrained agent per live SSH grant', () => {
  test('one grant reuses its own agent; a second ferret receives a different agent', async () => {
    const w = world();
    const first = await get(w);
    expect(await get(w)).toEqual(first);
    const second = await get(w, { ...lease, id: 'grant-b', ferret: 'ferret-b' });
    expect(second.socket).not.toBe(first.socket);
    expect(w.starts).toHaveLength(2);
    expect(w.loads[0]).toMatchObject({
      childPid: 10,
      restriction: { user: 'deploy', host: 'box.example', hostKeys: server.hostKeys, lifetimeSeconds: 10 },
    });
    expect(w.starts[0]).toMatchObject({ args: ['-d', '-a', first.socket, '-t', '10'] });
    await w.agents.stopAll();
  });

  test('expiry, ferret stop and archive end their agents and prevent reuse', async () => {
    const expired = world();
    await get(expired);
    expired.advance();
    await expect(get(expired)).rejects.toThrow();
    expect(expired.stopped).toEqual([10]);
    const stopped = world();
    await get(stopped);
    await stopped.agents.ferretEnded('ferret-a');
    expect(stopped.stopped).toEqual([10]);
    const archived = world();
    await get(archived);
    await archived.agents.accountEnded('DEPLOY', 'archived');
    expect(archived.stopped).toEqual([10]);
    await expect(get(archived)).rejects.toThrow();
  });

  test('audit starts only after loading and ends with successful signature count, including zero', async () => {
    const w = world();
    await get(w);
    expect(w.audits).toEqual([{ kind: 'started', ferret: 'ferret-a', account: 'DEPLOY', server: 'ss_00000001' }]);
    w.streams.get(10)?.enqueue(new TextEncoder().encode('debug1: process_sign_request2: good signa'));
    w.streams.get(10)?.enqueue(new TextEncoder().encode('ture\r\ndebug1: process_sign_request2: refusing\r\n'));
    await w.agents.ferretEnded('ferret-a');
    expect(w.audits.at(-1)).toEqual({
      kind: 'ended',
      ferret: 'ferret-a',
      account: 'DEPLOY',
      server: 'ss_00000001',
      reason: 'ferret-stopped',
      signatures: 1,
    });
    const zero = world();
    await get(zero);
    await zero.agents.accountEnded('DEPLOY', 'archived');
    expect(zero.audits.at(-1)).toMatchObject({ kind: 'ended', reason: 'archived', signatures: 0 });
  });
});
