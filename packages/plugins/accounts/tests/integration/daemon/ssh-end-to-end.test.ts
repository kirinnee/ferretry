/**
 * AN SSH KEY FOR ANY SERVER, END TO END (W3-3b): a real `sshd` on loopback, the real `ssh-keygen`, `ssh-agent`, `ssh-add` and `ssh`,
 * and the real plan. A ferret's `ssh` reaches the server with the key; the key was in no file, no argument and no environment of
 * anything that ran; and a server that is not the one the owner pinned gets a host-key failure and never a signature.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { bunSpawn } from '@ferretry/kernel/host';
import { AgentSupervisor } from '../../../daemon/lib/ssh-agents/agents.ts';
import { sshKeyTools } from '../../../daemon/adapters/ssh-tools.ts';
import { SshKeyService, sshAgentKey } from '../../../daemon/lib/ssh-keys/service.ts';
import { SshUse } from '../../../daemon/lib/ssh-keys/use.ts';
import { tmpRunFolder } from '../../support/run-folder.ts';
import { AccountDirectory, AccountVault, LoginStoreLock } from '../../unit/daemon/lib.ts';
import { CLOCK, FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments } from '../../unit/daemon/support.ts';

const SSHD = '/usr/sbin/sshd';
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const spawn = bunSpawn({ PATH }, () => undefined, {}, { PATH });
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

const freePort = async (): Promise<number> =>
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => (port === 0 ? reject(new Error('no port')) : resolve(port)));
    });
  });

/** A loopback sshd that lets exactly one public key in, as this user, and answers `echo`. */
async function sshd(dir: string, port: number, authorizedKey: string, label: string): Promise<void> {
  const hostKey = `${dir}/host-${label}`;
  spawnSync(programs['ssh-keygen'] as string, ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]);
  writeFileSync(`${dir}/authorized-${label}`, `${authorizedKey}\n`, { mode: 0o600 });
  writeFileSync(
    `${dir}/sshd-${label}.conf`,
    [
      `Port ${String(port)}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${hostKey}`,
      `AuthorizedKeysFile ${dir}/authorized-${label}`,
      `PidFile ${dir}/sshd-${label}.pid`,
      'UsePAM no',
      'StrictModes no',
      'PasswordAuthentication no',
      'KbdInteractiveAuthentication no',
      'PubkeyAuthentication yes',
      `AllowUsers ${userInfo().username}`,
    ].join('\n'),
  );
  const child = spawn.start(SSHD, ['-D', '-e', '-f', `${dir}/sshd-${label}.conf`], { sealed: true, ownGroup: true });
  void child.stdout.pipeTo(new WritableStream()).catch(() => undefined);
  void child.stderr.pipeTo(new WritableStream()).catch(() => undefined);
  cleanup.push(() => child.kill('SIGTERM'));
  for (let at = 0; at < 100; at += 1) {
    const up = await new Promise<boolean>(resolve => {
      const probe = createServer();
      probe.once('error', () => resolve(true));
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(false)));
    });
    if (up) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('sshd did not start');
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
  const agents = new AgentSupervisor(
    spawn,
    folder,
    {
      after: () => () => undefined,
      sleep: async (ms: number) => await new Promise(resolve => setTimeout(resolve, Number(ms))),
    } as never,
    { warn: () => undefined },
    async name => programs[name] as string,
    {
      label: 'e2e',
      knownHosts: () => '',
      unavailable: () => new Error('agent unavailable') as never,
    },
  );
  cleanup.push(() => {
    void agents.stopAll();
    folder.destroy();
    rmSync(dir, { recursive: true, force: true });
  });
  const keys = new SshKeyService({
    accounts: directory,
    tools: sshKeyTools(spawn, {
      keygen: async () => ({ program: programs['ssh-keygen'] as string }),
      keyscan: async () => ({ program: programs['ssh-keyscan'] as string }),
    }),
    keyChanged: key => agents.stop(sshAgentKey(key)),
    nowIso: () => '2026-12-21T09:00:00.000Z',
  });
  const use = new SshUse({
    accounts: directory,
    switchOf: async () => 'auto',
    agents,
    privateKey: async id => await vault.sshPrivateKey(id),
    ssh: async () => programs['ssh'] as string,
    grants: { need: async () => ({ kind: 'clear' }) },
    publish: async (name, text) => {
      await folder.publish(name, text, 0o600);
      return `${folder.path}/${name}`;
    },
    audit: async () => undefined,
  });
  return { dir, folder, directory, keys, use, index, sealed };
}

/** Runs what the shim would run: the plan's program and words, with an environment that holds nothing of the key's. */
const exec = (program: string, argv: readonly string[]) =>
  spawnSync(program, [...argv], { encoding: 'utf8', env: { PATH, HOME: '/nonexistent' }, timeout: 20_000 });

describe.skipIf(!runnable)('a ferret’s ssh to a real server, with a key it cannot read', () => {
  test('works for the pinned server, offers the key nowhere else, and leaves the private key in no file or argument', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const publicKey = made.ssh?.publicKey as string;
    const port = await freePort();
    await sshd(w.dir, port, publicKey, 'real');
    const user = userInfo().username;
    const added = await w.keys.addServer('DEPLOY', `${user}@127.0.0.1:${String(port)}`);
    const server = added.ssh?.servers[0]?.id as never;
    // The owner looks, compares and confirms the one fingerprint the server shows, and only then is it pinned.
    const seen = await w.keys.lookAtHostKeys('DEPLOY', server);
    const ed = seen.seen.find(key => key.type === 'ssh-ed25519');
    expect(ed).toBeDefined();
    await w.keys.pinHostKey('DEPLOY', server, ed?.fingerprint as string);

    const plan = await w.use.plan('ferret-a', ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'hello-from-the-box']);
    expect(plan.kind).toBe('run');
    if (plan.kind !== 'run') return;
    const ran = exec(plan.program, plan.argv);
    expect(ran.stderr).toBe('');
    expect(ran.stdout).toBe('hello-from-the-box\n');
    expect(ran.status).toBe(0);

    // The private key, opened here only to know what to look for, is in no file the machine wrote and in no word the ferret ran.
    const privateKey = (await w.use['deps'].privateKey('DEPLOY')) as string;
    const body = privateKey.split('\n').filter(line => line.length > 30)[1] as string;
    expect(JSON.stringify(plan)).not.toContain(body);
    for (const name of readdirSync(w.folder.path)) {
      const path = `${w.folder.path}/${name}`;
      if (!name.endsWith('.sock')) expect(readFileSync(path, 'utf8')).not.toContain(body);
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
    chmodSync(w.dir, 0o700);
  }, 60_000);

  test('a server that shows another host key than the pinned one gets a host-key failure and never a signature', async () => {
    const w = await world();
    await w.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    const made = await w.keys.putKey('DEPLOY', { make: true });
    const port = await freePort();
    await sshd(w.dir, port, made.ssh?.publicKey as string, 'real');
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
    const impostorDir = mkdtempSync(`${tmpdir()}/ssh-e2e-imp-`);
    cleanup.push(() => rmSync(impostorDir, { recursive: true, force: true }));
    // Stop the real one: take its pid down and bring an impostor up on the same port.
    const pid = Number(readFileSync(`${w.dir}/sshd-real.pid`, 'utf8').trim());
    process.kill(pid, 'SIGTERM');
    await new Promise(resolve => setTimeout(resolve, 500));
    await sshd(impostorDir, port, made.ssh?.publicKey as string, 'impostor');
    const plan = await w.use.plan('ferret-a', ['-p', String(port), `${user}@127.0.0.1`, 'echo', 'owned']);
    expect(plan.kind).toBe('run');
    if (plan.kind !== 'run') return;
    const ran = exec(plan.program, plan.argv);
    expect(ran.status).not.toBe(0);
    expect(ran.stdout).toBe('');
    expect(ran.stderr).toMatch(/host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/iu);
  }, 60_000);
});
