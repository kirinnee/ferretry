/**
 * AN SSH KEY FOR ANY SERVER, END TO END (W3-3b): a real `sshd` on loopback, the real `ssh-keygen`, `ssh-agent`, `ssh-add` and `ssh`,
 * and the real plan. A ferret's `ssh` reaches the server with the key; the key was in no file, no argument and no environment of
 * anything that ran; and a server that is not the one the owner pinned gets a host-key failure and never a signature.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeSealedDocuments, FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import accounts from '../../../daemon/index.ts';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import { bunSpawn, config, scopedLog, state } from '@ferretry/kernel/host';
import manifest from '../../../manifest.ts';
import { tmpdir, userInfo } from 'node:os';
import { GrantAgents } from '../../../daemon/lib/ssh-keys/grant-agents.ts';
import { SshGrants } from '../../../daemon/lib/ssh-keys/grants.ts';
import { createGrantFolder, loadGrantKey } from '../../../daemon/adapters/ssh-grant-agent.ts';
import { sshKeyTools } from '../../../daemon/adapters/ssh-tools.ts';
import { SshKeyService } from '../../../daemon/lib/ssh-keys/service.ts';
import { SshUse } from '../../../daemon/lib/ssh-keys/use.ts';
import { tmpRunFolder } from '../../support/run-folder.ts';
import { AccountDirectory, AccountVault, LoginStoreLock } from '../../unit/daemon/lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from '../../unit/daemon/support.ts';

const SSHD = '/usr/sbin/sshd';
const kernelSpawn = bunSpawn(
  { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  () => undefined,
  {},
  { PATH: process.env.PATH ?? '/usr/bin:/bin' },
);
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const have = (program: string): string | undefined => {
  const found = spawnSync('sh', ['-c', `command -v ${program}`], { encoding: 'utf8' }).stdout.trim();
  return found === '' ? undefined : found;
};
const programs = Object.fromEntries(
  ['ssh', 'ssh-keygen', 'ssh-keyscan', 'ssh-agent', 'ssh-add'].map(name => [name, have(name)]),
);
const runnable = existsSync(SSHD) && Object.values(programs).every(found => found !== undefined);

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

/**
 * A REAL `sshd`, one per connection in inetd mode (`sshd -i`) behind a loopback listener on a port the system chose: no fixed port
 * and no probe-then-close race. It lets exactly one public key in, as this user, and runs the command it is given (`echo`).
 * `current` names which server answers the next connection, so a test can put an impostor on the same address.
 */
function sshServer(dir: string, authorizedKey: string) {
  const confs = new Map<string, string>();
  for (const label of ['real', 'impostor']) {
    const hostKey = `${dir}/host-${label}`;
    spawnSync(programs['ssh-keygen'] as string, ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]);
    writeFileSync(`${dir}/authorized-${label}`, `${authorizedKey}\n`, { mode: 0o600 });
    writeFileSync(
      `${dir}/sshd-${label}.conf`,
      [
        `HostKey ${hostKey}`,
        `AuthorizedKeysFile ${dir}/authorized-${label}`,
        'UsePAM no',
        'StrictModes no',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'PubkeyAuthentication yes',
        `AllowUsers ${userInfo().username}`,
      ].join('\n'),
    );
    confs.set(label, `${dir}/sshd-${label}.conf`);
  }
  const state = { current: 'real' };
  const server = createServer(socket => {
    const child = spawn(SSHD, ['-i', '-e', '-f', confs.get(state.current) as string], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
    socket.on('error', () => child.kill('SIGTERM'));
    socket.on('close', () => child.kill('SIGTERM'));
    child.on('error', () => socket.destroy());
    child.on('exit', () => socket.destroy());
  });
  cleanup.push(() => server.close());
  return new Promise<{ port: number; state: { current: string } }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address !== 'object' || address === null) reject(new Error('no port'));
      else resolve({ port: address.port, state });
    });
  });
}

async function world() {
  const dir = mkdtempSync(`${tmpdir()}/ssh-e2e-`);
  const folder = tmpRunFolder();
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const lock = new LoginStoreLock();
  const directory = new AccountDirectory(index, sealed, cipher, CLOCK, { lock });
  const vault = new AccountVault(index, sealed, cipher, { lock, clock: CLOCK });
  let offset = 0;
  const deadlines = new Set<() => void>();
  const clock = {
    nowMs: () => Date.now() + offset,
    after: (ms: number, callback: () => void) => {
      deadlines.add(callback);
      const timer = setTimeout(callback, ms);
      return () => {
        deadlines.delete(callback);
        clearTimeout(timer);
      };
    },
    sleep: async (ms: number) => await new Promise<void>(resolve => setTimeout(resolve, ms)),
  };
  const open = new Map<string, number>();
  let next = 0;
  const grants = new SshGrants({
    nowMs: clock.nowMs,
    asks: {
      raise: async () => {
        const id = `ask-${String(next++)}`;
        open.set(id, 1);
        return { ok: true, id };
      },
      read: async id => (open.has(id) ? { revision: 1, raisedAt: 'now' } : undefined),
      close: async id => {
        open.delete(id);
      },
      closeIfRevision: async (id, revision) => {
        if (open.get(id) !== revision) return false;
        open.delete(id);
        return true;
      },
    },
  });
  const audits: unknown[] = [];
  const children: Array<ReturnType<typeof kernelSpawn.start>> = [];
  const loadFailures: string[] = [];
  const agents = new GrantAgents({
    spawn: {
      start: (...args) => {
        const child = kernelSpawn.start(...args);
        children.push(child);
        return child;
      },
    },
    clock: clock as never,
    program: async () => programs['ssh-agent'] as string,
    createFolder: async () => await createGrantFolder(folder.path),
    load: async (...args) => {
      try {
        await loadGrantKey(...args);
      } catch (error) {
        if ((error as { retry?: boolean }).retry !== true)
          loadFailures.push(error instanceof Error ? error.message : 'unknown');
        throw error;
      }
    },
    isLive: lease => grants.isLive(lease),
    audit: async event => {
      audits.push(event);
    },
  });
  cleanup.push(() => {
    void agents.stopAll();
    folder.destroy();
    rmSync(dir, { recursive: true, force: true });
  });
  const keys = new SshKeyService({
    accounts: directory,
    tools: sshKeyTools(kernelSpawn, {
      keygen: async () => ({ program: programs['ssh-keygen'] as string }),
      keyscan: async () => ({ program: programs['ssh-keyscan'] as string }),
    }),
    keyChanged: async () => {
      await grants.accountEnded('DEPLOY');
      await agents.accountEnded('DEPLOY', 'key-changed');
    },
    nowIso: () => '2026-12-21T09:00:00.000Z',
  });
  const use = new SshUse({
    accounts: directory,
    switchOf: async () => 'auto',
    agents,
    privateKey: async id => await vault.sshPrivateKey(id),
    ssh: async () => programs.ssh as string,
    grants,
    audit: async () => undefined,
  });
  const approve = async (ferret: string, argv: readonly string[]) => {
    await use.plan(ferret, argv);
    const card = (await grants.cards()).find(card => card.ferret === ferret);
    if (card === undefined) throw new Error('No SSH approval card');
    expect(await grants.answer(card.ask, card.revision, true)).toBe('granted');
  };
  return {
    dir,
    folder,
    directory,
    keys,
    use,
    index,
    sealed,
    vault,
    agents,
    grants,
    audits,
    children,
    loadFailures,
    approve,
    expire: () => {
      offset += 8 * 3_600_000 + 1;
      for (const deadline of [...deadlines]) deadline();
    },
  };
}

/**
 * Runs what the shim would run: the plan's program and words, with an environment that holds nothing of the key's. It is async
 * on purpose: the `sshd` it talks to lives in THIS process (a listener), which a blocking spawn would starve.
 */
const exec = async (program: string, argv: readonly string[]) =>
  await new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn(program, [...argv], { env: { PATH, HOME: '/nonexistent' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += String(chunk)));
    child.stderr.on('data', chunk => (stderr += String(chunk)));
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('close', status => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });

describe.skipIf(!runnable)('a ferret’s ssh to a real server, with a key it cannot read', () => {
  test('an in-flight signature loses its real agent before the Never snapshot is published', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const { port } = await sshServer(w.dir, made.ssh?.publicKey as string);
    const user = userInfo().username;
    const server = (await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`)).ssh?.servers[0]?.id as never;
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    await w.keys.pinHostKey('DEPLOY', server, seen.seen.find(key => key.type === 'ssh-ed25519')!.fingerprint);
    const args = ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'signed-after-never'];
    await w.approve('ferret-a', args);
    const plan = await w.use.plan('ferret-a', args);
    if (plan.kind !== 'run') throw new Error('missing approved plan');
    const agent = w.children[0]!;
    let exited = false;
    void agent.exited.then(() => {
      exited = true;
    });
    const socket = plan.argv.find(word => word.startsWith('IdentityAgent='))!.slice('IdentityAgent='.length);
    const signing = Promise.withResolvers<void>();
    // Relay ordinary agent traffic. Pause the actual process immediately before forwarding a signing request.
    const proxy = createServer(client => {
      const upstream = connect(socket);
      cleanup.push(() => {
        client.destroy();
        upstream.destroy();
      });
      upstream.pipe(client);
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
      let pending = Buffer.alloc(0);
      client.on('data', chunk => {
        pending = Buffer.concat([pending, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
        while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
          const end = 4 + pending.readUInt32BE(0);
          const frame = pending.subarray(0, end);
          pending = pending.subarray(end);
          if (frame[4] === 13) {
            process.kill(agent.pid, 'SIGSTOP');
            upstream.write(frame, () => signing.resolve());
          } else upstream.write(frame);
        }
      });
    });
    const proxyPath = `${w.dir}/proxy.sock`;
    await new Promise<void>(resolve => proxy.listen(proxyPath, resolve));
    cleanup.push(() => proxy.close());
    const running = exec(
      plan.program,
      plan.argv.map(word => (word === `IdentityAgent=${socket}` ? `IdentityAgent=${proxyPath}` : word)),
    );
    await Promise.race([
      signing.promise,
      running.then(result => {
        throw new Error(`SSH ended before a signature request: ${result.stderr}`);
      }),
    ]);

    const def = manifest.data.config[0];
    if (def?.shape !== 'file') throw new Error('accounts config must be a file');
    const clock = fixedClock();
    const files = config.createConfigFiles({
      home: w.dir,
      fs: state.createNodeHostFs(),
      clock,
      log: scopedLog(() => undefined, 'atomic-never'),
      binary: 'fy',
      defs: [{ plugin: 'accounts', def }],
    });
    await files.write('accounts', def, undefined, 'switches:\n  DEPLOY: ask-first\n');
    const prepare = GrantAgents.prototype.prepareAccountEnd;
    const retiring = Promise.withResolvers<void>();
    const stop = spyOn(GrantAgents.prototype, 'prepareAccountEnd').mockImplementation(function (id) {
      const pending = prepare.call(w.agents, id);
      retiring.resolve();
      return pending;
    });
    const h = await testHost({
      plugins: [accounts],
      clock,
      configPorts: id => files.port(id),
      fakes: {
        gate: { audit: async () => undefined },
        vault: new FakeVault(),
        asks: new StubAsksV2Store().view('accounts'),
        sealed: new FakeSealedDocuments(),
      },
    });
    let goneAtPublish: boolean | undefined;
    await h.runJob('accounts.sign-in-rules');
    const published = Promise.withResolvers<void>();
    files.port('accounts').watch(def, () => {
      goneAtPublish = exited;
      published.resolve();
    });
    try {
      writeFileSync(`${w.dir}/config/accounts.yaml`, 'switches:\n  DEPLOY: never\n');
      const reload = files.reload();
      await Promise.race([retiring.promise, published.promise]);
      if (goneAtPublish === undefined)
        expect(files.port('accounts').file(def)).toMatchObject({ switches: { DEPLOY: 'ask-first' } });
      await clock.advance(250);
      await reload;
      expect(goneAtPublish).toBe(true);
      expect(() => process.kill(agent.pid, 0)).toThrow();
      expect(existsSync(socket)).toBe(false);
      const result = await running;
      expect(result.status).not.toBe(0);
      expect(result.stdout).toBe('');
    } finally {
      stop.mockRestore();
      await h.stop();
      agent.kill('SIGKILL');
    }
  }, 60_000);

  test('a real disk reload kills the live grant as Never takes effect, before directory diagnostics finish', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const { port } = await sshServer(w.dir, made.ssh?.publicKey as string);
    const user = userInfo().username;
    const server = (await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`)).ssh?.servers[0]?.id as never;
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    await w.keys.pinHostKey(
      'DEPLOY',
      server,
      (seen.seen.find(key => key.type === 'ssh-ed25519') as { fingerprint: string }).fingerprint,
    );
    const args = ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'before-disk-never'];
    await w.approve('ferret-a', args);
    const plan = await w.use.plan('ferret-a', args);
    if (plan.kind !== 'run') throw new Error('expected an approved SSH plan');
    expect((await exec(plan.program, plan.argv)).status).toBe(0);

    const endGrants = SshGrants.prototype.accountEnded;
    const endAgents = GrantAgents.prototype.accountEnded;
    const grantsRevoked = spyOn(SshGrants.prototype, 'accountEnded').mockImplementation(async id => {
      await endGrants.call(w.grants, id);
    });
    const agentsRevoked = spyOn(GrantAgents.prototype, 'accountEnded').mockImplementation(async (id, reason) => {
      await endAgents.call(w.agents, id, reason);
    });
    const h = await testHost({
      plugins: [accounts],
      fakes: {
        gate: { audit: async () => undefined },
        vault: new FakeVault(),
        asks: new StubAsksV2Store().view('accounts'),
        sealed: new FakeSealedDocuments(),
      },
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let loading: Promise<void> | undefined;
    try {
      const def = manifest.data.config[0];
      if (def?.shape !== 'file') throw new Error('accounts config is a file');
      const disk = state.createNodeHostFs();
      let pause = false;
      const fs = new Proxy(disk, {
        get(target, key) {
          if (key === 'list')
            return async (path: string) => {
              if (pause && path === `${w.dir}/config` && effective()?.switches?.DEPLOY === 'never') {
                entered.resolve();
                await release.promise;
              }
              return await target.list(path);
            };
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const files = config.createConfigFiles({
        home: w.dir,
        fs,
        clock: h.clock,
        log: scopedLog(() => undefined, 'disk-never'),
        binary: 'fy',
        defs: [{ plugin: 'accounts', def }],
      });
      const effective = () => files.port('accounts').file(def) as { switches?: Record<string, string> } | undefined;
      await files.write('accounts', def, undefined, 'switches:\n  DEPLOY: ask-first\n');
      files.port('accounts').watch(def, () => h.setConfig('accounts.yaml', effective()));
      writeFileSync(`${w.dir}/config/accounts.yaml`, 'switches:\n  DEPLOY: never\n');
      pause = true;
      loading = files.reload();
      await entered.promise;
      expect(effective()?.switches?.DEPLOY).toBe('never');
      expect(grantsRevoked).toHaveBeenCalledWith('DEPLOY');
      expect(agentsRevoked).toHaveBeenCalledWith('DEPLOY', 'switch-changed');
      expect((await exec(plan.program, plan.argv)).status).not.toBe(0);
      expect(await w.use.plan('ferret-a', args)).toMatchObject({ kind: 'refused' });
    } finally {
      release.resolve();
      await loading;
      await h.stop();
      grantsRevoked.mockRestore();
      agentsRevoked.mockRestore();
    }
  }, 60_000);

  test.each([false, true])(
    'a file Never edit revokes the live agent and approval (immediate Ask first: %s)',
    async restore => {
      const w = await world();
      await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
      const made = await w.keys.putKey('DEPLOY', { make: true });
      const { port } = await sshServer(w.dir, made.ssh?.publicKey as string);
      const user = userInfo().username;
      const server = (await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`)).ssh?.servers[0]
        ?.id as never;
      const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
      await w.keys.pinHostKey(
        'DEPLOY',
        server,
        (seen.seen.find(key => key.type === 'ssh-ed25519') as { fingerprint: string }).fingerprint,
      );
      const args = ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'before-never'];
      await w.approve('ferret-a', args);
      const plan = await w.use.plan('ferret-a', args);
      expect(plan.kind).toBe('run');
      if (plan.kind !== 'run') return;
      expect((await exec(plan.program, plan.argv)).status).toBe(0);

      const endGrants = SshGrants.prototype.accountEnded;
      const endAgents = GrantAgents.prototype.accountEnded;
      const grantsRevoked = spyOn(SshGrants.prototype, 'accountEnded').mockImplementation(async id => {
        await endGrants.call(w.grants, id);
      });
      const agentsRevoked = spyOn(GrantAgents.prototype, 'accountEnded').mockImplementation(async (id, reason) => {
        await endAgents.call(w.agents, id, reason);
      });
      const h = await testHost({
        plugins: [accounts],
        fakes: {
          gate: { audit: async () => undefined },
          vault: new FakeVault(),
          asks: new StubAsksV2Store().view('accounts'),
          sealed: new FakeSealedDocuments(),
        },
      });
      try {
        expect(
          (await h.request('PUT', '/v1/accounts/DEPLOY', { as: owner(), body: { label: 'Deploy', kind: 'ssh-key' } }))
            .status,
        ).toBe(200);
        // This is the effective config watcher, without the account switch route. Never cannot be skipped by a quick toggle.
        h.setConfig('accounts.yaml', { switches: { DEPLOY: 'never' } });
        if (restore) h.setConfig('accounts.yaml', { switches: { DEPLOY: 'ask-first' } });
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(grantsRevoked).toHaveBeenCalledWith('DEPLOY');
        expect(agentsRevoked).toHaveBeenCalledWith('DEPLOY', 'switch-changed');
        expect((await exec(plan.program, plan.argv)).status).not.toBe(0);
        // w reads Ask first: the old yes must be gone even after Never is removed.
        expect(await w.use.plan('ferret-a', args)).toMatchObject({ kind: 'refused' });
        expect((await w.grants.cards()).some(card => card.ferret === 'ferret-a')).toBe(true);
      } finally {
        await h.stop();
        grantsRevoked.mockRestore();
        agentsRevoked.mockRestore();
      }
    },
    60_000,
  );

  test('renaming DEPLOY to NEW then archiving NEW retires the original grant agent', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const { port } = await sshServer(w.dir, made.ssh?.publicKey as string);
    const user = userInfo().username;
    const server = (await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`)).ssh?.servers[0]?.id as never;
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    await w.keys.pinHostKey(
      'DEPLOY',
      server,
      (seen.seen.find(key => key.type === 'ssh-ed25519') as { fingerprint: string }).fingerprint,
    );
    const args = ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'before-rename'];
    await w.approve('ferret-a', args);
    const plan = await w.use.plan('ferret-a', args);
    expect(plan.kind).toBe('run');
    if (plan.kind !== 'run') return;
    expect((await exec(plan.program, plan.argv)).status).toBe(0);

    // Exercise the actual owner routes. Their agent-revocation port points at this real loaded agent.
    const endAccount = GrantAgents.prototype.accountEnded;
    const revoke = spyOn(GrantAgents.prototype, 'accountEnded').mockImplementation(async (account, reason) => {
      await w.grants.accountEnded(account);
      await endAccount.call(w.agents, account, reason);
    });
    cleanup.push(() => revoke.mockRestore());
    const h = await testHost({
      plugins: [accounts],
      fakes: {
        gate: { audit: async () => undefined },
        vault: new FakeVault(),
        asks: new StubAsksV2Store().view('accounts'),
        sealed: new FakeSealedDocuments(),
      },
    });
    expect(
      (await h.request('PUT', '/v1/accounts/DEPLOY', { as: owner(), body: { label: 'Deploy', kind: 'ssh-key' } }))
        .status,
    ).toBe(200);
    expect((await h.request('POST', '/v1/accounts/DEPLOY/rename', { as: owner(), body: { to: 'NEW' } })).status).toBe(
      200,
    );
    expect((await h.request('POST', '/v1/accounts/NEW/archive', { as: owner() })).status).toBe(200);
    expect((await exec(plan.program, plan.argv)).status).not.toBe(0);
    expect(w.audits).toContainEqual({
      kind: 'ended',
      account: 'DEPLOY',
      server,
      ferret: 'ferret-a',
      reason: 'renamed',
      signatures: 1,
    });
  }, 60_000);

  test('works for the pinned server, offers the key nowhere else, and leaves the private key in no file or argument', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const publicKey = made.ssh?.publicKey as string;
    const { port } = await sshServer(w.dir, publicKey);
    const user = userInfo().username;
    const added = await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`);
    const server = added.ssh?.servers[0]?.id as never;
    // The owner looks, compares and confirms the one fingerprint the server shows, and only then is it pinned.
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    const ed = seen.seen.find(key => key.type === 'ssh-ed25519');
    expect(ed).toBeDefined();
    await w.keys.pinHostKey('DEPLOY', server, ed?.fingerprint as string);

    await w.approve('ferret-a', ['-p', String(port), `${user}@127.0.0.1`]);
    const plan = await w.use.plan('ferret-a', ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'hello-from-the-box']);
    expect(w.loadFailures).toEqual([]);
    expect(plan.kind).toBe('run');
    if (plan.kind !== 'run') return;
    const ran = await exec(plan.program, plan.argv);
    expect(ran.stderr).toBe('');
    expect(ran.stdout).toBe('hello-from-the-box\n');
    expect(ran.status).toBe(0);

    // The private key, opened here only to know what to look for, is in no file the machine wrote and in no word the ferret ran.
    const privateKey = (await w.vault.sshPrivateKey('DEPLOY')) as string;
    const body = privateKey.split('\n').filter(line => line.length > 30)[1] as string;
    expect(JSON.stringify(plan)).not.toContain(body);
    for (const name of readdirSync(w.folder.path, { recursive: true }) as string[]) {
      const path = `${w.folder.path}/${name}`;
      if (statSync(path).isFile()) expect(readFileSync(path, 'utf8')).not.toContain(body);
    }
    expect(JSON.stringify(w.index.document)).not.toContain(body);
    expect(JSON.stringify(made)).not.toContain(body);
    // Only the agent holds it: the socket the plan named lists exactly this key.
    const socket = plan.argv.find(word => word.startsWith('IdentityAgent='))?.slice('IdentityAgent='.length) as string;
    const listed = spawnSync(programs['ssh-add'] as string, ['-l'], {
      encoding: 'utf8',
      env: { SSH_AUTH_SOCK: socket },
    });
    expect(listed.stdout).toContain(made.ssh?.fingerprint as string);
    // Another legitimate test server accepts the same public key, but this grant does not cover its host key.
    const otherDir = mkdtempSync(`${tmpdir()}/ssh-other-`);
    cleanup.push(() => rmSync(otherDir, { recursive: true, force: true }));
    const other = await sshServer(otherDir, publicKey);
    const otherKnown = `${otherDir}/known_hosts`;
    writeFileSync(otherKnown, `[127.0.0.1]:${String(other.port)} ${readFileSync(`${otherDir}/host-real.pub`, 'utf8')}`);
    const otherArgv = plan.argv.map(word =>
      word === String(port)
        ? String(other.port)
        : word.startsWith('UserKnownHostsFile=')
          ? `UserKnownHostsFile=${otherKnown}`
          : word,
    );
    const outsideGrant = await exec(plan.program, otherArgv);
    expect(outsideGrant.status).not.toBe(0);
    expect(outsideGrant.stdout).toBe('');
    // A second ferret must have its own approval and receives a different constrained agent.
    const args = ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'second-ferret'];
    expect(await w.use.plan('ferret-b', args)).toMatchObject({ kind: 'refused' });
    await w.approve('ferret-b', args);
    const second = await w.use.plan('ferret-b', args);
    expect(second.kind).toBe('run');
    if (second.kind !== 'run') return;
    expect(second.argv.find(word => word.startsWith('IdentityAgent='))).not.toBe(`IdentityAgent=${socket}`);
    expect((await exec(second.program, second.argv)).status).toBe(0);
    await w.grants.ferretEnded('ferret-a');
    await w.agents.ferretEnded('ferret-a');
    expect((await exec(plan.program, plan.argv)).status).not.toBe(0);
    expect((await exec(second.program, second.argv)).status).toBe(0);
    // This pins the successful-signature marker against the actual installed OpenSSH agent.
    expect(w.audits).toContainEqual({
      kind: 'ended',
      account: 'DEPLOY',
      server,
      ferret: 'ferret-a',
      reason: 'ferret-stopped',
      signatures: 1,
    });
    await w.directory.archive('DEPLOY');
    await w.grants.accountEnded('DEPLOY');
    await w.agents.accountEnded('DEPLOY', 'archived');
    expect((await exec(second.program, second.argv)).status).not.toBe(0);
    expect(w.audits).toContainEqual({
      kind: 'ended',
      account: 'DEPLOY',
      server,
      ferret: 'ferret-b',
      reason: 'archived',
      signatures: 2,
    });
    chmodSync(w.dir, 0o700);
  }, 60_000);

  test('a server that shows another host key than the pinned one gets a host-key failure and never a signature', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const { port, state } = await sshServer(w.dir, made.ssh?.publicKey as string);
    const user = userInfo().username;
    const server = (await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`)).ssh?.servers[0]?.id as never;
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    // The owner confirms a fingerprint that is NOT the one this server shows (a ferret's own box on the same name would have its own key).
    const wrong = made.ssh?.fingerprint as string;
    await expect(w.keys.pinHostKey('DEPLOY', server, wrong)).rejects.toMatchObject({ refusal: 'invalid_change' });
    expect(seen.seen.length).toBeGreaterThan(0);
    // Pin the genuine key, then swap in an impostor on the same address: ssh refuses it and no signature is ever offered.
    await w.keys.pinHostKey(
      'DEPLOY',
      server,
      (seen.seen.find(key => key.type === 'ssh-ed25519') as { fingerprint: string }).fingerprint,
    );
    // An impostor now answers on the same address, with a host key of its own.
    state.current = 'impostor';
    await w.approve('ferret-a', ['-p', String(port), `${user}@127.0.0.1`]);
    const plan = await w.use.plan('ferret-a', ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'owned']);
    expect(w.loadFailures).toEqual([]);
    expect(plan.kind).toBe('run');
    if (plan.kind !== 'run') return;
    const ran = await exec(plan.program, plan.argv);
    expect(ran.status).not.toBe(0);
    expect(ran.stdout).toBe('');
    expect(ran.stderr).toMatch(/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/iu);
  }, 60_000);

  test('expiry tears down the real agent and a previously issued plan can no longer authenticate', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const { port } = await sshServer(w.dir, made.ssh?.publicKey as string);
    const user = userInfo().username;
    const server = (await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`)).ssh?.servers[0]?.id as never;
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    await w.keys.pinHostKey(
      'DEPLOY',
      server,
      (seen.seen.find(key => key.type === 'ssh-ed25519') as { fingerprint: string }).fingerprint,
    );
    const args = ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'before-expiry'];
    await w.approve('ferret-a', args);
    const plan = await w.use.plan('ferret-a', args);
    expect(plan.kind).toBe('run');
    if (plan.kind !== 'run') return;
    expect((await exec(plan.program, plan.argv)).status).toBe(0);
    w.expire();
    expect((await exec(plan.program, plan.argv)).status).not.toBe(0);
    expect(await w.use.plan('ferret-a', args)).toMatchObject({ kind: 'refused' });
    expect(w.audits).toContainEqual({
      kind: 'ended',
      account: 'DEPLOY',
      server,
      ferret: 'ferret-a',
      reason: 'expired',
      signatures: 1,
    });
  }, 60_000);
});
