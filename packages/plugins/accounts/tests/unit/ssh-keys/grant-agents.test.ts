import { describe, expect, test } from 'bun:test';
import { GrantAgents } from '../../../daemon/lib/ssh-keys/grant-agents.ts';
import { SshGrants, type SshGrantLease } from '../../../daemon/lib/ssh-keys/grants.ts';
import { aHostKey } from './world.ts';

const lease: SshGrantLease = {
  id: 'grant-a',
  ferret: 'ferret-a',
  account: 'DEPLOY',
  server: 'ss_00000001',
  expiresAt: 10_000,
};
const server = { id: 'ss_00000001', host: 'box.example', user: 'deploy', hostKeys: [aHostKey()] };

function world(
  options: Partial<ConstructorParameters<typeof GrantAgents>[0]> & { exitReject?: boolean; killError?: boolean } = {},
) {
  let now = 0;
  let pid = 10;
  const stopped: number[] = [];
  const starts: unknown[] = [];
  const loads: unknown[] = [];
  const audits: unknown[] = [];
  const timers: Array<() => void> = [];
  const removed: string[] = [];
  const exits = new Map<number, (code: number) => void>();
  const rejects = new Map<number, (error: Error) => void>();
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
          exited: new Promise<number>((resolve, reject) => {
            exits.set(id, resolve);
            rejects.set(id, reject);
          }),
          kill: () => {
            stopped.push(id);
            try {
              streams.get(id)?.close();
            } catch {
              /* Stream may already have ended. */
            }
            if (options.exitReject === true) rejects.get(id)?.(new Error('exit unavailable'));
            else exits.get(id)?.(0);
            if (options.killError === true) throw new Error('already exited');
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
    ...options,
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
    exited: (id: number) => {
      streams.get(id)?.close();
      exits.get(id)?.(0);
    },
    advance: () => {
      now = 10_001;
      for (const fire of timers) fire();
    },
  };
}

const get = (w: ReturnType<typeof world>, grant = lease) =>
  w.agents.forGrant(grant, server, 'ssh-ed25519 public', async () => 'private');

describe('one destination-constrained agent per live SSH grant', () => {
  test.each(['rejected', 'stalled', 'thrown'] as const)(
    'a confirmed exit with %s socket removal remains in the bounded names-and-pid audit',
    async mode => {
      const exit = Promise.withResolvers<number>();
      const removal = Promise.withResolvers<void>();
      const w = world({
        spawn: {
          start: () =>
            ({
              pid: 88,
              exited: exit.promise,
              kill: () => exit.resolve(0),
              stdout: new ReadableStream({ start: c => c.close() }),
              stderr: new ReadableStream({ start: c => c.close() }),
            }) as never,
        },
        createFolder: async () => ({
          path: '/run/remaining-socket',
          publish: async () => undefined,
          destroy: async () => undefined,
          disconnect: () => {
            if (mode === 'thrown') throw new Error('socket removal unavailable');
            if (mode === 'rejected') return Promise.reject(new Error('socket removal unavailable'));
            return removal.promise;
          },
        }),
      });
      await get(w);
      const stopping = w.agents.prepareAccountEnd('DEPLOY').catch(() => undefined);
      try {
        // Cleanup has completed: exit alone must not drop a still-unconfirmed socket from the ledger.
        await new Promise<void>(resolve => setImmediate(resolve));
        w.agents.auditUnconfirmed('OTHER');
        expect(w.audits.filter(event => (event as { kind: string }).kind === 'unconfirmed')).toEqual([]);
        w.agents.auditUnconfirmed('DEPLOY');
        expect(w.audits).toContainEqual({
          kind: 'unconfirmed',
          ferret: 'ferret-a',
          account: 'DEPLOY',
          server: 'ss_00000001',
          pid: 88,
          exitConfirmed: true,
          socketRemovalConfirmed: false,
        });
      } finally {
        removal.resolve();
        await stopping;
        await w.agents.stopAll();
      }
      if (mode === 'stalled') {
        w.audits.length = 0;
        w.agents.auditUnconfirmed('DEPLOY');
        expect(w.audits).toEqual([]);
      }
    },
  );

  test('config retirement sends TERM then bounded KILL, unlinks the socket, and confirms actual exit', async () => {
    const exit = Promise.withResolvers<number>();
    const signals: string[] = [];
    let unlinked = false;
    const w = world({
      spawn: {
        start: () =>
          ({
            pid: 42,
            stdout: new ReadableStream({ start: c => c.close() }),
            stderr: new ReadableStream({ start: c => c.close() }),
            exited: exit.promise,
            kill: (signal: string) => void signals.push(signal),
          }) as never,
      },
      createFolder: async () => ({
        path: '/run/grant',
        publish: async () => undefined,
        destroy: async () => undefined,
        disconnect: async () => {
          unlinked = true;
        },
      }),
    });
    await get(w);
    const stopping = w.agents.prepareAccountEnd('DEPLOY');
    let confirmed = false;
    void stopping.then(() => {
      confirmed = true;
    });
    await Promise.resolve();
    expect(signals).toEqual(['SIGTERM']);
    expect(unlinked).toBe(true);
    expect(confirmed).toBe(false);
    w.timers.at(-1)!();
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(confirmed).toBe(false);
    exit.resolve(0);
    await stopping;
    expect(confirmed).toBe(true);
  });

  test('an unconfirmed process exit audits its pid and names without waiting for cleanup', async () => {
    const exit = Promise.withResolvers<number>();
    const w = world({
      spawn: {
        start: () =>
          ({
            pid: 77,
            stdout: new ReadableStream({ start: c => c.close() }),
            stderr: new ReadableStream({ start: c => c.close() }),
            exited: exit.promise,
            kill: () => undefined,
          }) as never,
      },
    });
    await get(w);
    void w.agents.prepareAccountEnd('DEPLOY');
    w.agents.auditUnconfirmed('DEPLOY');
    expect(w.audits).toContainEqual({
      kind: 'unconfirmed',
      ferret: 'ferret-a',
      account: 'DEPLOY',
      server: 'ss_00000001',
      pid: 77,
      exitConfirmed: false,
      socketRemovalConfirmed: false,
    });
    exit.resolve(0);
    await w.agents.stopAll();
  });

  test.each(['load-failed', 'agent-exited', 'start-failed'])(
    '%s invalidates only its lease, so the next request asks again',
    async failure => {
      let next = 0;
      const open = new Set<string>();
      const grants = new SshGrants({
        nowMs: () => 0,
        asks: {
          raise: async () => {
            const id = `ask-${String(next++)}`;
            open.add(id);
            return { ok: true, id };
          },
          read: async id => (open.has(id) ? { revision: 1, raisedAt: 'now' } : undefined),
          close: async id => {
            open.delete(id);
          },
          closeIfRevision: async id => open.delete(id),
        },
      });
      const need = { ferret: lease.ferret, account: lease.account, server: lease.server, target: 'deploy@box.example' };
      await grants.need(need);
      await grants.answer('ask-0', 1, true);
      const first = grants.lease(need);
      if (first === undefined) throw new Error('missing approved lease');
      let fail = true;
      const w = world({
        invalidate: ended => grants.invalidate(ended),
        isLive: held => grants.isLive(held),
        program: async () => {
          if (fail && failure === 'start-failed') throw new Error('temporary executable failure');
          return '/usr/bin/ssh-agent';
        },
        load: async (_socket, _pid, read) => {
          if (fail && failure === 'load-failed') throw new Error('temporary load failure');
          expect(await read()).toBe('private');
        },
      });
      if (failure === 'agent-exited') {
        await get(w, first);
        w.exited(10);
        await Promise.resolve();
      } else await expect(get(w, first)).rejects.toThrow('verified destination-constrained');
      expect(grants.isLive(first)).toBe(false);
      expect(await grants.need(need)).toMatchObject({ kind: 'asked', ask: 'ask-1' });
      fail = false;
      expect(await grants.answer('ask-1', 1, true)).toBe('granted');
      const fresh = grants.lease(need);
      if (fresh === undefined) throw new Error('missing fresh approved lease');
      expect(fresh.id).not.toBe(first.id);
      await expect(get(w, fresh)).resolves.toMatchObject({ socket: expect.stringContaining('agent.sock') });
      await w.agents.stopAll();
    },
  );

  test('an unreadable child exit and an already-ended process still release the grant and its folder', async () => {
    const w = world({ exitReject: true, killError: true });
    await get(w);
    await w.agents.stopAll();
    expect(w.removed).toEqual(['/run/grant-10']);
    expect(w.audits.at(-1)).toMatchObject({ kind: 'ended', reason: 'daemon-stopped' });
  });

  test('a grant with less than one second remaining refuses without loading a key', async () => {
    const w = world();
    await expect(get(w, { ...lease, expiresAt: 500 })).rejects.toThrow();
    expect(w.loads).toEqual([]);
    expect(w.starts).toEqual([]);
  });

  test('a grant that drops below one second while its process starts also refuses', async () => {
    let now = 0;
    let loaded = false;
    const w = world({
      clock: { nowMs: () => now, after: () => () => undefined },
      spawn: {
        start: () => {
          now = 9_500;
          return {
            pid: 42,
            stdout: new ReadableStream({ start: c => c.close() }),
            stderr: new ReadableStream({ start: c => c.close() }),
            exited: Promise.resolve(0),
            kill: () => undefined,
          } as never;
        },
      },
      load: async () => {
        loaded = true;
      },
    });
    await expect(get(w)).rejects.toThrow();
    expect(loaded).toBe(false);
  });

  test('a failed marker-version probe is unknown, and a failing cleanup or audit never returns key material', async () => {
    const unknown = world({
      markerKnown: async () => {
        throw new Error('version unavailable');
      },
    });
    await get(unknown);
    await unknown.agents.stopAll();
    expect(unknown.audits.at(-1)).toMatchObject({ signatures: 'unknown' });
    const cleanup = world({
      createFolder: async () => ({
        path: '/run/cleanup',
        publish: async () => undefined,
        destroy: async () => {
          throw new Error('gone');
        },
      }),
    });
    await get(cleanup);
    await cleanup.agents.stopAll();
    const refused = world({
      load: async () => {
        throw new Error('load failed');
      },
      audit: async () => {
        throw new Error('audit failed');
      },
    });
    await expect(get(refused)).rejects.toThrow('verified destination-constrained');
  });

  test('a peer mismatch refuses before any key is read, audits names only and stops the child', async () => {
    const w = world({
      load: async () => {
        throw new Error('agent peer mismatch');
      },
    });
    let opened = false;
    await expect(
      w.agents.forGrant(lease, server, 'public', async () => {
        opened = true;
        return 'secret';
      }),
    ).rejects.toThrow();
    expect(opened).toBe(false);
    expect(w.stopped).toEqual([10]);
    expect(w.audits).toEqual([
      { kind: 'refused', ferret: 'ferret-a', account: 'DEPLOY', server: 'ss_00000001', reason: 'agent-peer-mismatch' },
    ]);
  });

  test('an older agent never falls back to an unconstrained load', async () => {
    let attempts = 0;
    const w = world({
      load: async () => {
        attempts++;
        throw new Error('OpenSSH 8.9 or newer is required.');
      },
    });
    await expect(get(w)).rejects.toThrow('OpenSSH 8.9');
    expect(attempts).toBe(1);
    expect(w.stopped).toEqual([10]);
  });

  test('missing trusted program, too-long socket and changed key/pin fail closed', async () => {
    const missing = world({
      program: async () => {
        throw new Error('missing');
      },
    });
    await expect(get(missing)).rejects.toThrow();
    expect(missing.starts).toEqual([]);
    const long = world({
      createFolder: async () => ({
        path: '/'.repeat(101),
        publish: async () => undefined,
        destroy: async () => undefined,
      }),
    });
    await expect(get(long)).rejects.toThrow();
    expect(long.starts).toEqual([]);
    const changed = world();
    await get(changed);
    await expect(
      changed.agents.forGrant(lease, { ...server, user: 'other' }, 'public', async () => 'private'),
    ).rejects.toThrow();
    await expect(get(changed)).rejects.toThrow();
    expect(changed.stopped).toEqual([10]);
  });

  test('a stopped daemon and a revoked ledger grant never start an agent', async () => {
    const w = world();
    await w.agents.stopAll();
    await expect(get(w)).rejects.toThrow();
    const revoked = world({ isLive: () => false });
    await expect(get(revoked)).rejects.toThrow();
    expect(revoked.starts).toEqual([]);
  });

  test('a folder still being created when its ferret stops is destroyed, and no key is opened', async () => {
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let removed = false;
    const w = world({
      createFolder: async () => {
        ready.resolve();
        await release.promise;
        return {
          path: '/run/late',
          publish: async () => undefined,
          destroy: async () => {
            removed = true;
          },
        };
      },
    });
    const pending = get(w);
    await ready.promise;
    await w.agents.ferretEnded('ferret-a');
    release.resolve();
    await expect(pending).rejects.toThrow();
    expect(w.starts).toEqual([]);
    expect(removed).toBe(true);
  });

  test('a loading grant that expires stops its child and cannot publish a plan', async () => {
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const w = world({
      load: async () => {
        ready.resolve();
        await release.promise;
      },
    });
    const pending = get(w);
    await ready.promise;
    w.advance();
    release.resolve();
    await expect(pending).rejects.toThrow();
    expect(w.stopped).toEqual([10]);
    expect(w.audits.some(event => (event as { kind: string }).kind === 'started')).toBe(false);
  });

  test('only not-yet-listening connections are retried, with a bounded retry count', async () => {
    let attempts = 0;
    const clock = { nowMs: () => 0, after: () => () => undefined, sleep: async () => undefined };
    const w = world({
      clock,
      load: async () => {
        if (++attempts < 2) throw { retry: true };
      },
    });
    await get(w);
    expect(attempts).toBe(2);
    await w.agents.stopAll();
    attempts = 0;
    const unavailable = world({
      clock,
      load: async () => {
        attempts++;
        throw { retry: true };
      },
    });
    await expect(get(unavailable)).rejects.toThrow();
    expect(attempts).toBe(100);
  });

  test('unknown markers or a broken debug stream cannot fabricate zero use', async () => {
    const w = world({ markerKnown: async () => false });
    await get(w);
    await w.agents.ferretEnded('ferret-a');
    expect(w.audits.at(-1)).toMatchObject({ kind: 'ended', signatures: 'unknown' });
    const broken = world();
    await get(broken);
    broken.streams.get(10)?.error(new Error('closed'));
    await broken.agents.ferretEnded('ferret-a');
    expect(broken.audits.at(-1)).toMatchObject({ kind: 'ended', signatures: 'unknown' });
  });

  test('an unexpected agent exit ends the grant and audit failure never exposes a key', async () => {
    const w = world();
    await get(w);
    w.exited(10);
    await w.agents.ferretEnded('ferret-a');
    await expect(get(w)).rejects.toThrow();
    const loud = world({
      audit: async () => {
        throw new Error('audit down');
      },
    });
    await get(loud);
    await loud.agents.stopAll();
  });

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
