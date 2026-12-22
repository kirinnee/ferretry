import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  GIT_ACCOUNT_KEYS,
  type GitAccount,
  type GitApiCall,
  GitProjectKeysState,
  projectKeyName,
} from '../../contract/index.ts';
import { ProjectKeyService } from '../../daemon/features/project-keys/service.ts';
import type { KeyAgents } from '../../daemon/lib/key-agents.ts';
import { lentAgents } from './run-folder.ts';
import { AccountLocks } from '../../daemon/lib/account-locks.ts';

const P = '3f2b8c1e-aaaa-4bbb-8ccc-123456789abc';
const Q = '9d4e7a20-bbbb-4ccc-8ddd-0123456789ab';
const A = 'github-1';
const B = 'github-2';
const account = (id: string): GitAccount => ({
  id,
  provider: 'github',
  host: 'github.com',
  hostUserId: id.slice(7),
  login: id,
  scopes: [],
  keys: {},
  createdAt: '2026-12-01T00:00:00.000Z' as ProjectInfo['createdAt'],
});
const project = (id = P, accounts = [A], name = 'App'): ProjectInfo => ({
  id: id as ProjectInfo['id'],
  path: `/work/${id}`,
  name,
  accounts,
  source: 'existing-folder',
  createdAt: '2026-12-01T00:00:00.000Z' as ProjectInfo['createdAt'],
});
const defer = () => {
  let resolve = () => {};
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

function world(initial = [project()]) {
  const folder = new MemoryStateFolder();
  const state = folder.port([GitProjectKeysState, GIT_ACCOUNT_KEYS.state]);
  const sealed = new FakeSealedDocuments().open(state, GIT_ACCOUNT_KEYS);
  const projects = { value: initial as readonly ProjectInfo[] | undefined };
  const accounts = new Map([A, B].map(id => [id, account(id)]));
  const registrations: { id: number; key: string; title: string; path: string; account: string }[] = [];
  const calls: { account: string; call: GitApiCall }[] = [];
  const nameOf = (project: string, account: string) => `${project}:${account}`;
  const live = new Set<string>();
  const publicFiles = new Set<string>();
  const locks = new AccountLocks();
  /** Every signing-only socket a boot (or a launch) asked for: account, project and the real agent socket in front of it. */
  const signingStarted: string[] = [];
  let next = 100;
  let intercept: ((id: string, call: GitApiCall) => Promise<void>) | undefined;
  const flags = { offline: false, refuseDelete: false, losePost: false, signingFails: 0 };
  const warnings: string[] = [];
  const agents = {
    release: async (project: string, account: string) => {
      live.delete(nameOf(project, account));
      publicFiles.delete(nameOf(project, account));
    },
    socketFor: async (project: string, account: string, privateKey: () => Promise<string | undefined>) => {
      if ((await privateKey()) === undefined) return undefined;
      live.add(nameOf(project, account));
      return `/agent/${nameOf(project, account)}.sock`;
    },
    publicKeyFile: async (project: string, account: string) => {
      publicFiles.add(nameOf(project, account));
      return `/agent/${nameOf(project, account)}.pub`;
    },
    generateKey: lentAgents.generateKey,
    knownHostsFile: async () => '/agent/known_hosts',
  };
  const deps = {
    state,
    sealed,
    locks,
    agents: agents as unknown as KeyAgents,
    projects: async () => projects.value,
    accounts: {
      find: async (id: string) => accounts.get(id),
      list: async () => [...accounts.values()],
      recordKeys: async () => {},
      api: async (id: string, call: GitApiCall) => {
        calls.push({ account: id, call });
        await intercept?.(id, call);
        if (flags.offline) throw new Error('offline');
        if (call.method === 'POST') {
          const body = call.body as { title: string; key: string };
          const key = { id: ++next, ...body, path: call.path, account: id };
          registrations.push(key);
          if (flags.losePost) throw new Error('response lost after registration');
          return { headers: {}, status: 201, body: key };
        }
        if (call.method === 'GET')
          return {
            headers: {},
            status: 200,
            body: registrations.filter(key => key.account === id && key.path === call.path.split('?')[0]),
          };
        if (flags.refuseDelete) return { headers: {}, status: 502, body: null };
        const at = registrations.findIndex(key => `${key.path}/${key.id}` === call.path && key.account === id);
        if (at >= 0) registrations.splice(at, 1);
        return { headers: {}, status: at < 0 ? 404 : 204, body: null };
      },
    },
    machineName: () => 'test',
    now: () => '2026-12-01T00:00:00.000Z',
    log: { warn: (message: string) => void warnings.push(message) },
    audit: async () => {},
    signingSocket: async (account: string, project: string, real: string) => {
      if (flags.signingFails > 0) {
        flags.signingFails -= 1;
        throw new Error('cannot bind');
      }
      signingStarted.push(`${account} ${project} ${real}`);
      return real.replace('.sock', '.sig');
    },
  };
  const service = new ProjectKeyService(deps);
  return {
    service,
    restart: () => new ProjectKeyService(deps),
    state,
    sealed,
    agents,
    projects,
    accounts,
    calls,
    registrations,
    flags,
    live,
    signingStarted,
    warnings,
    publicFiles,
    locks,
    intercept: (fn: typeof intercept) => {
      intercept = fn;
    },
  };
}

describe('durable project key recovery', () => {
  test('the public write-ahead record exists before sealing; orphan private entries are swept', async () => {
    const w = world();
    const put = w.sealed.put.bind(w.sealed);
    w.sealed.put = async (name, value) => {
      const read = await w.state.read(GitProjectKeysState);
      expect(
        read.ok && read.value?.keys.some(key => projectKeyName(key.projectId, key.accountId) === name && !key.complete),
      ).toBe(true);
      await put(name, value);
    };
    await w.service.reconcile();
    expect((await w.service.read()).keys[0]?.complete).toBe(true);
    await put(projectKeyName(Q, A), 'unreferenced synthetic value');
    await w.restart().reconcile();
    expect(await w.sealed.names()).toEqual([projectKeyName(P, A)]);
  });

  test('an uncertain POST is kept across offline restart and disconnect, then found by public key and deleted on reconnect', async () => {
    const w = world();
    w.flags.losePost = true;
    w.intercept(async (_id, call) => {
      if (call.method === 'GET') w.flags.offline = true;
    });
    await w.service.reconcile();
    const before = await w.service.read();
    expect(before.keys).toEqual([]);
    expect(before.pending).toHaveLength(2);
    expect(before.pending[0]).toMatchObject({ projectId: P, accountId: A, localClosed: true });
    expect(before.pending[0]?.hostKeyId).toBeUndefined();
    expect(before.pending[0]?.fingerprint).toStartWith('SHA256:');
    expect(await w.sealed.names()).toEqual([]);
    w.projects.value = [];
    await w.restart().reconcile();
    expect((await w.service.read()).pending).toEqual(before.pending);
    w.accounts.delete(A);
    await w.restart().reconcile();
    expect((await w.service.read()).pending).toEqual(before.pending);
    w.accounts.set(A, account(A));
    w.flags.offline = false;
    w.flags.losePost = false;
    w.intercept(undefined);
    await w.restart().reconcile();
    expect(w.registrations).toEqual([]);
    expect((await w.service.read()).pending).toEqual([]);
  });

  test('replacement closes the old key locally before remote I/O; failed remote deletion remains durable while the new key works', async () => {
    const w = world();
    await w.service.reconcile();
    await w.service.launchKit(A, P);
    const old = (await w.service.read()).keys[0];
    w.projects.value = [project(P, [B])];
    w.flags.refuseDelete = true;
    w.intercept(async (_id, call) => {
      if (call.method !== 'DELETE') return;
      expect(w.live.size).toBe(0);
      expect(w.publicFiles.size).toBe(0);
      expect(await w.sealed.names()).toEqual([]);
      expect((await w.service.read()).pending.some(entry => entry.fingerprint === old?.fingerprint)).toBe(true);
    });
    await w.service.reconcile();
    const after = await w.service.read();
    expect(after.keys).toHaveLength(1);
    expect(after.keys[0]?.accountId).toBe(B);
    expect(after.pending).toHaveLength(2);
    w.intercept(undefined);
    await w.service.launchKit(B, P);
    const live = [...w.live];
    w.flags.refuseDelete = false;
    await w.restart().reconcile();
    expect((await w.service.read()).pending).toEqual([]);
    expect([...w.live]).toEqual(live);
  });

  test('disconnect writes every retirement before destroying any key, and retains deletions without an account token', async () => {
    const w = world([project(), project(Q)]);
    await w.service.reconcile();
    await w.service.launchKit(A, P);
    await w.service.launchKit(A, Q);
    const release = w.agents.release;
    w.agents.release = async (project, account) => {
      const file = await w.service.read();
      expect(file.keys).toEqual([]);
      expect(file.pending).toHaveLength(4);
      await release(project, account);
    };
    w.flags.refuseDelete = true;
    w.intercept(async (_id, call) => {
      if (call.method === 'DELETE') {
        expect(w.live.size).toBe(0);
        expect(await w.sealed.names()).toEqual([]);
      }
    });
    await w.locks.run(A, () => w.service.detachAccount(A));
    w.accounts.delete(A);
    await w.restart().reconcile();
    expect((await w.service.read()).pending).toHaveLength(4);
    w.agents.release = release;
    w.intercept(undefined);
    w.flags.refuseDelete = false;
    w.accounts.set(A, account(A));
    w.projects.value = [];
    await w.restart().reconcile();
    expect(w.registrations).toEqual([]);
    expect((await w.service.read()).pending).toEqual([]);
  });

  test.each(['remove', 'change'] as const)(
    'a project %s during slow retirement never provisions its stale desired account',
    async action => {
      const w = world();
      await w.service.reconcile();
      w.projects.value = [project(P, [B])];
      const entered = defer();
      const release = defer();
      let once = true;
      w.intercept(async (_id, call) => {
        if (call.method === 'DELETE' && once) {
          once = false;
          entered.resolve();
          await release.promise;
        }
      });
      const running = w.service.reconcile();
      await entered.promise;
      w.projects.value = action === 'remove' ? [] : [project(P, [A])];
      expect(await w.service.has(P, B)).toBe(false);
      release.resolve();
      await running;
      expect(w.calls.filter(entry => entry.account === B && entry.call.method === 'POST')).toEqual([]);
    },
  );

  test('a crash after disconnect records but before local cleanup is finished is recovered on the next reconcile', async () => {
    const w = world([project(), project(Q)]);
    await w.service.reconcile();
    const release = w.agents.release;
    w.agents.release = async () => {
      throw new Error('process stopped during local cleanup');
    };
    await expect(w.locks.run(A, () => w.service.detachAccount(A))).rejects.toThrow('process stopped');
    const interrupted = await w.service.read();
    expect(interrupted.keys).toEqual([]);
    expect(interrupted.pending).toHaveLength(4);
    expect(interrupted.pending.every(entry => !entry.localClosed)).toBe(true);
    expect(await w.sealed.names()).toHaveLength(2);
    w.agents.release = release;
    w.projects.value = [];
    await w.restart().reconcile();
    expect(await w.sealed.names()).toEqual([]);
    expect((await w.service.read()).pending).toEqual([]);
    expect(w.registrations).toEqual([]);
  });

  test('link changes while an agent starts cannot publish a launch kit or port socket', async () => {
    for (const port of [false, true]) {
      const w = world();
      await w.service.reconcile();
      const socketFor = w.agents.socketFor;
      w.agents.socketFor = async (project, account, read) => {
        const result = await socketFor(project, account, read);
        w.projects.value = [];
        return result;
      };
      if (port) expect(await w.service.agentSocket(A, P)).toBeUndefined();
      else await expect(w.service.launchKit(A, P)).rejects.toMatchObject({ status: 503 });
    }
  });

  test('launch and port recheck the current link; warm starts nothing when Projects cannot confirm it', async () => {
    const w = world();
    await w.service.reconcile();
    w.projects.value = [project(P, [B])];
    await expect(w.service.launchKit(A, P)).rejects.toMatchObject({ status: 503 });
    expect(await w.service.agentSocket(A, P)).toBeUndefined();
    w.projects.value = undefined;
    await w.restart().warm();
    // The agent itself could not start: that is the other sentence.
    expect(w.warnings).toEqual(['git-accounts: a project key agent was not brought back at boot']);
    expect(w.live.size).toBe(0);
    expect(await w.service.agentSocket(A, P)).toBeUndefined();
  });

  test("a boot brings back the signing-only socket of every finished key that signs, in front of that key's own agent", async () => {
    const w = world([project(P, [A]), project(Q, [A, B])]);
    await w.service.reconcile();
    const keys = (await w.service.read()).keys.filter(key => key.complete);
    expect(keys).toHaveLength(3);
    expect(keys.every(key => key.signingKeyId !== undefined)).toBe(true);
    expect(w.signingStarted).toEqual([]);
    await w.restart().warm();
    expect([...w.signingStarted].sort()).toEqual(
      keys
        .map(key => {
          return `${key.accountId} ${key.projectId} /agent/${key.projectId}:${key.accountId}.sock`;
        })
        .sort(),
    );
  });

  test('a boot starts no signing socket for a key that cannot sign', async () => {
    const w = world();
    await w.service.reconcile();
    const file = await w.service.read();
    await w.state.update(GitProjectKeysState, current => ({
      ...(current ?? { format: 1 as const, keys: [], pending: [] }),
      keys: file.keys.map(key => ({ ...key, signingKeyId: undefined })),
    }));
    await w.restart().warm();
    expect(w.signingStarted).toEqual([]);
    expect(w.live.size).toBe(1);
  });

  test('a signing socket that cannot start is said in the log and does not stop the boot: the next key is still brought back', async () => {
    const w = world([project(P, [A]), project(Q, [A])]);
    await w.service.reconcile();
    w.flags.signingFails = 1;
    await w.restart().warm();
    // The agent itself came back (both are live below): the warning names only the signing socket.
    expect(w.warnings).toEqual(['git-accounts: a project key signing socket was not brought back at boot']);
    expect(w.signingStarted).toHaveLength(1);
    expect(w.live.size).toBe(2);
  });

  test('a valid very long name provisions with a bounded project label and title', async () => {
    const w = world([project(P, [A], 'Long name '.repeat(100))]);
    await w.service.reconcile();
    const made = (await w.service.read()).keys[0];
    expect(made?.complete).toBe(true);
    expect(made?.projectName.length).toBe(81);
    expect(made?.title.length).toBeLessThan(200);
    expect(made?.projectName).toEndWith('…');
  });
});
