import { afterEach, expect, spyOn, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { config, scopedLog, state } from '@ferretry/kernel/host';
import accounts from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { SshGrants } from '../../../daemon/lib/ssh-keys/grants.ts';
import { GrantAgents } from '../../../daemon/lib/ssh-keys/grant-agents.ts';
import { aHostKey } from './world.ts';

const undo: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const run of undo.splice(0).reverse()) await run();
});
const need = { ferret: 'new-ferret', account: 'DEPLOY', server: 'ss_00000000', target: 'deploy@box' };

test.each([
  ['same account', 'exit'],
  ['same account', 'socket'],
  ['different accounts', 'exit'],
  ['different accounts', 'socket'],
] as const)('a failed %s %s retirement waits for the other agent before publishing Never', async (scope, failure) => {
  const w = await world();
  const entered = Promise.withResolvers<void>();
  const exits = [Promise.withResolvers<number>(), Promise.withResolvers<number>()];
  const signals: string[][] = [[], []];
  const accounts = ['DEPLOY', scope === 'same account' ? 'DEPLOY' : 'OTHER'];
  let next = 0;
  const agents = new GrantAgents({
    spawn: {
      start: () => {
        const index = next++;
        return {
          pid: 70 + index,
          exited: exits[index]!.promise,
          kill: (signal: string) => {
            signals[index]!.push(signal);
            if (index === 0) {
              if (failure === 'exit') exits[0]!.reject(new Error('exit observation failed'));
              else exits[0]!.resolve(0);
            }
          },
          stdout: new ReadableStream({ start: c => c.close() }),
          stderr: new ReadableStream({ start: c => c.close() }),
        } as never;
      },
    },
    clock: w.clock,
    program: async () => '/usr/bin/ssh-agent',
    load: async () => undefined,
    createFolder: async () => {
      const index = next;
      return {
        path: `/run/grant-${String(index)}`,
        publish: async () => undefined,
        destroy: async () => undefined,
        disconnect: async () => {
          if (index === 0 && failure === 'socket') throw new Error('socket removal failed');
        },
      };
    },
    audit: async () => undefined,
  });
  undo.push(async () => {
    exits[1]!.resolve(0);
    await agents.stopAll();
  });
  for (const [index, account] of accounts.entries())
    await agents.forGrant(
      {
        id: `grant-${String(index)}`,
        ferret: `ferret-${String(index)}`,
        account,
        server: need.server,
        expiresAt: w.clock.nowMs() + 10_000,
      },
      { id: need.server, host: 'box', user: 'deploy', hostKeys: [aHostKey()] },
      'public',
      async () => 'private',
    );
  const prepare = GrantAgents.prototype.prepareAccountEnd;
  const stop = spyOn(GrantAgents.prototype, 'prepareAccountEnd').mockImplementation(account => {
    const pending = prepare.call(agents, account);
    entered.resolve();
    return pending;
  });
  undo.push(() => stop.mockRestore());
  w.fs.seed('/home/fy/config/accounts.yaml', 'switches:\n  DEPLOY: never\n  OTHER: never\n');
  const reload = w.files.reload();
  await entered.promise;
  try {
    await w.clock.advance(100);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(signals[1]).toEqual(['SIGTERM']);
    expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
  } finally {
    exits[1]!.resolve(0);
    await reload;
  }
  expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'never', OTHER: 'never' } });
});

async function world() {
  const fs = state.createMemoryHostFs();
  const clock = fixedClock();
  const def = manifest.data.config[0];
  if (def?.shape !== 'file') throw new Error('accounts config is a file');
  const files = config.createConfigFiles({
    home: '/home/fy',
    fs,
    clock,
    log: scopedLog(() => undefined, 'reload'),
    binary: 'fy',
    defs: [{ plugin: 'accounts', def }],
  });
  await files.write('accounts', def, undefined, 'switches:\n  DEPLOY: ask-first\n');
  let grants: SshGrants | undefined;
  const original = SshGrants.prototype.accountEnded;
  const capture = spyOn(SshGrants.prototype, 'accountEnded').mockImplementation(function (this: SshGrants, account) {
    grants = this;
    return original.call(this, account);
  });
  undo.push(() => capture.mockRestore());
  const h = await testHost({
    plugins: [accounts],
    clock,
    configPorts: plugin => files.port(plugin),
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new FakeSealedDocuments(),
    },
  });
  undo.push(() => h.stop());
  await h.runJob('accounts.sign-in-rules');
  expect(
    (await h.request('PUT', '/v1/accounts/DEPLOY', { as: owner(), body: { label: 'Deploy', kind: 'ssh-key' } })).status,
  ).toBe(200);
  expect((await h.request('POST', '/v1/accounts/DEPLOY/ssh-key', { as: owner(), body: { make: true } })).status).toBe(
    200,
  );
  if (grants === undefined) throw new Error('missing SSH grant service');
  await files.write('accounts', def, undefined, 'switches:\n  DEPLOY: ask-first\n');
  return { fs, clock, files, grants, def, effective: () => files.port('accounts').file(def) };
}

test.each(['unchanged', 'rejected', 'failed', 'fingerprint-rejected'] as const)(
  'the first explicit reload after a write blocks grants during its boot fingerprint (%s)',
  async mode => {
    const w = await world();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const info = w.fs.info;
    w.fs.info = async path => {
      if (path === '/home/fy/config/accounts.yaml') {
        entered.resolve();
        await release.promise;
        if (mode === 'fingerprint-rejected') throw new Error('fingerprint unavailable');
      }
      return await info(path);
    };
    if (mode === 'rejected') w.fs.seed('/home/fy/config/accounts.yaml', 'switches: [');
    if (mode === 'failed') {
      w.fs.seed('/home/fy/config/accounts.yaml', 'switches:\n  DEPLOY: never\n');
      w.fs.writeAtomic = async () => {
        throw new Error('disk write failed');
      };
    }
    const reload = w.files.reload().catch(() => undefined);
    await entered.promise;
    try {
      expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    } finally {
      release.resolve();
      await reload;
    }
    expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
    expect(await w.grants.need(need)).toMatchObject({ kind: 'asked' });
  },
);

test.each(['unchanged', 'rejected', 'failed'] as const)(
  'reload %s freezes grants before the first file read and releases them under the surviving policy',
  async mode => {
    const w = await world();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = w.fs.readTail;
    w.fs.readTail = async (path, maximum) => {
      if (path === '/home/fy/config/accounts.yaml') {
        entered.resolve();
        await release.promise;
      }
      return await read(path, maximum);
    };
    if (mode === 'rejected') w.fs.seed('/home/fy/config/accounts.yaml', 'switches: [');
    if (mode === 'failed') {
      w.fs.seed('/home/fy/config/accounts.yaml', 'switches:\n  DEPLOY: never\n');
      w.fs.writeAtomic = async () => {
        throw new Error('disk write failed');
      };
    }
    const reload = w.files.reload().catch(() => undefined);
    await entered.promise;
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    release.resolve();
    await reload;
    expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
    expect(await w.grants.need(need)).toMatchObject({ kind: 'asked' });
  },
);

test.each(['timeout', 'failed', 'socket-timeout', 'socket-failed'] as const)(
  'a %s stop publishes Never within the bound, reports unconfirmed exit, and refuses grants throughout',
  async mode => {
    const w = await world();
    const entered = Promise.withResolvers<void>();
    const exit = Promise.withResolvers<number>();
    const removal = Promise.withResolvers<void>();
    const socketFailure = mode.startsWith('socket-');
    const rows: unknown[] = [];
    const old = new GrantAgents({
      spawn: {
        start: () =>
          ({
            pid: 77,
            exited: exit.promise,
            kill: () => {
              if (socketFailure) exit.resolve(0);
            },
            stdout: new ReadableStream({ start: c => c.close() }),
            stderr: new ReadableStream({ start: c => c.close() }),
          }) as never,
      },
      clock: w.clock,
      program: async () => '/usr/bin/ssh-agent',
      load: async () => undefined,
      createFolder: async () => ({
        path: '/run/old-grant',
        publish: async () => undefined,
        destroy: async () => undefined,
        disconnect: async () => {
          if (mode === 'socket-failed') throw new Error('sensitive subprocess output');
          if (mode === 'socket-timeout') await removal.promise;
        },
      }),
      audit: async event => void rows.push(event),
    });
    await old.forGrant(
      {
        id: 'old-grant',
        ferret: 'old-ferret',
        account: 'DEPLOY',
        server: need.server,
        expiresAt: w.clock.nowMs() + 10_000,
      },
      { id: need.server, user: 'deploy', host: 'box', hostKeys: [aHostKey()] },
      'public',
      async () => 'private',
    );
    undo.push(async () => {
      exit.resolve(0);
      removal.resolve();
      await old.stopAll();
    });
    const prepare = GrantAgents.prototype.prepareAccountEnd;
    const audit = GrantAgents.prototype.auditUnconfirmed;
    const stop = spyOn(GrantAgents.prototype, 'prepareAccountEnd').mockImplementation(account => {
      const stopping = prepare.call(old, account);
      if (mode === 'failed') exit.reject(new Error('sensitive subprocess output'));
      entered.resolve();
      return stopping;
    });
    const unconfirmed = spyOn(GrantAgents.prototype, 'auditUnconfirmed').mockImplementation(account =>
      audit.call(old, account),
    );
    undo.push(
      () => stop.mockRestore(),
      () => unconfirmed.mockRestore(),
    );
    w.fs.seed('/home/fy/config/accounts.yaml', 'switches:\n  DEPLOY: never\n');
    const reload = w.files.reload();
    await entered.promise;
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    if (mode.endsWith('timeout')) {
      await w.clock.advance(1_999);
      expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
      await w.clock.advance(1);
    }
    await reload;
    expect(w.effective()).toMatchObject({ switches: { DEPLOY: 'never' } });
    expect(unconfirmed).toHaveBeenCalledWith('DEPLOY');
    expect(rows).toContainEqual({
      kind: 'unconfirmed',
      account: 'DEPLOY',
      server: need.server,
      ferret: 'old-ferret',
      pid: 77,
      exitConfirmed: socketFailure,
      socketRemovalConfirmed: !socketFailure,
    });
    expect(JSON.stringify(rows)).not.toContain('sensitive subprocess output');
    expect(await w.grants.need(need)).toMatchObject({ kind: 'unavailable' });
    exit.resolve(0);
    removal.resolve();
  },
);
