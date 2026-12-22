/**
 * A stand-in for Accounts' loan of the supervisor (`SshAgentsPort`), for Git accounts' own tests: it makes the SAME spawn calls
 * the real supervisor makes (`ssh-agent -D -a <socket>`, then the key on `ssh-add -` stdin, SIGTERM on release) against the
 * test's spawn, so a push test can still prove where the private key goes. The real supervisor and its limits are proved in
 * Accounts' own tests; a test here never reaches Accounts' daemon code (another package is reached by its contract).
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ChildHandle } from '@ferretry/kernel/contract';
import type { SshAgentsApi, SshAgentSupervisor, SuperviseOptions } from '@ferretry/plugin-accounts/contract';

/** SIGTERM, then wait for the child to be gone (a rejected exit counts as gone). */
async function end(child: ChildHandle | undefined): Promise<void> {
  if (child === undefined) return;
  child.kill('SIGTERM');
  await child.exited.then(
    () => undefined,
    () => undefined,
  );
}

function supervise(options: SuperviseOptions): SshAgentSupervisor {
  const running = new Map<string, ChildHandle>();
  const path = (id: string) => `${options.folder.path}/${id}.sock`;
  return {
    socketFor: async (id, privateKey) => {
      if (running.has(id)) return path(id);
      const key = await privateKey();
      if (key === undefined) return undefined;
      const agent = await options.programs('ssh-agent');
      const add = await options.programs('ssh-add');
      running.set(id, options.spawn.start(agent, ['-D', '-a', path(id)], { sealed: true, ownGroup: true }));
      // Wait (in real time) until the agent listens, as the real supervisor does: a test host's clock only moves when told.
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const probe = await options.spawn.run(add, ['-l'], { sealed: true, env: { SSH_AUTH_SOCK: path(id) } });
        if (probe.exitCode !== 2) break;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      await options.spawn.run(add, ['-'], { sealed: true, env: { SSH_AUTH_SOCK: path(id) }, stdin: key });
      return path(id);
    },
    stop: id => {
      running.get(id)?.kill('SIGTERM');
      running.delete(id);
    },
    // An agent removes its socket as it EXITS: release and stopAll return only after that, as the real supervisor does, so
    // nothing that scans the folder afterwards can race an entry that is still going away.
    release: async id => {
      await end(running.get(id));
      running.delete(id);
      await options.folder.remove(`${id}.pub`);
    },
    stopAll: async () => {
      const all = [...running.values()];
      running.clear();
      await Promise.all(all.map(end));
    },
    socketPath: path,
    publicKeyFile: async (id, publicKey) => {
      await options.folder.publish(`${id}.pub`, `${publicKey.trim()}\n`, 0o644);
      return `${options.folder.path}/${id}.pub`;
    },
    knownHostsFile: async () => {
      await options.folder.publish('known_hosts', options.policy.knownHosts(), 0o600);
      return `${options.folder.path}/known_hosts`;
    },
  };
}

/** A real ed25519 key from `ssh-keygen` when this machine has it (a test that signs through the agent needs one), else `undefined`. */
function keygen(comment: string): ReturnType<SshAgentsApi['generateKey']> | undefined {
  const dir = mkdtempSync(`${tmpdir()}/fake-agent-key-`);
  try {
    const made = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', `${dir}/k`], {
      stdio: 'ignore',
    });
    if (made.status !== 0) return undefined;
    const publicKey = readFileSync(`${dir}/k.pub`, 'utf8').trim();
    const blob = Buffer.from(publicKey.split(' ')[1] ?? '', 'base64');
    return {
      privateKey: readFileSync(`${dir}/k`, 'utf8'),
      publicKey,
      fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`,
    };
  } catch {
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The loan: real agent NAMES (so a path matches what Accounts would make) and a made-up well-formed key, so a unit test runs no
 * `ssh-keygen`. `realKeys` (integration tests only) makes a real key when ssh-keygen exists.
 */
export function fakeSshAgents(options: { readonly realKeys?: boolean } = {}): SshAgentsApi {
  return {
    supervise,
    generateKey: comment => {
      const real = options.realKeys === true ? keygen(comment) : undefined;
      if (real !== undefined) return real;
      const blob = randomBytes(51);
      return {
        privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${randomBytes(64).toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n`,
        publicKey: `ssh-ed25519 ${blob.toString('base64')} ${comment}`,
        fingerprint: `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`,
      };
    },
  };
}
