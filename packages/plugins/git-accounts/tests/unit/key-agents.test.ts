import { describe, expect, test } from 'bun:test';
import type { AgentKey, SshAgentsApi, SshAgentSupervisor, SuperviseOptions } from '@ferretry/plugin-accounts/contract';
import { BorrowedAgents, gitAgentPolicy } from '../../daemon/lib/key-agents.ts';
import { tmpRunFolder } from './run-folder.ts';

const folder = tmpRunFolder();
const quiet = { warn: () => undefined };
const clock = { after: () => () => undefined, sleep: async () => undefined };
const spawn = {
  run: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
  start: () => {
    throw new Error('unused');
  },
};

/** Accounts' loan, recording what it was asked. */
function loan() {
  const asked: string[] = [];
  const made: SuperviseOptions[] = [];
  const supervisor: SshAgentSupervisor = {
    sweepLeftovers: async () => void asked.push('sweep'),
    socketFor: async (id: AgentKey, read) => {
      asked.push(`socket ${id} ${String(await read())}`);
      return `/agents/${id}.sock`;
    },
    stop: () => undefined,
    release: async id => void asked.push(`release ${id}`),
    stopAll: async () => void asked.push('stopAll'),
    socketPath: id => `/agents/${id}.sock`,
    publicKeyFile: async (id, pub) => {
      asked.push(`pub ${id} ${pub}`);
      return `/agents/${id}.pub`;
    },
    knownHostsFile: async () => '/agents/known_hosts',
  };
  const api: SshAgentsApi = {
    supervise: options => {
      made.push(options);
      return supervisor;
    },
    agentKey: (project, account) => `${project}+${account}`,
    generateKey: comment => ({ privateKey: 'private', publicKey: `pub ${comment}`, fingerprint: 'SHA256:x' }),
  };
  return { api, asked, made };
}

const agents = (lend: () => SshAgentsApi | undefined, extra: { processes?: never } = {}) =>
  new BorrowedAgents({
    lend,
    spawn,
    clock,
    log: quiet,
    folder,
    programs: async name => name,
    policy: gitAgentPolicy,
    ...extra,
  });

describe('Git accounts borrows Accounts’ one supervisor', () => {
  test('the pair is turned into the agent name by Accounts, and one supervisor serves every call', async () => {
    const lent = loan();
    const borrowed = agents(() => lent.api);
    expect(await borrowed.socketFor('p', 'a', async () => 'KEY')).toBe('/agents/p+a.sock');
    expect(await borrowed.publicKeyFile('p', 'a', 'ssh-ed25519 AAAA')).toBe('/agents/p+a.pub');
    expect(await borrowed.knownHostsFile()).toBe('/agents/known_hosts');
    await borrowed.release('p', 'a');
    await borrowed.sweepLeftovers();
    await borrowed.stopAll();
    expect(borrowed.generateKey('me').publicKey).toBe('pub me');
    expect(lent.made).toHaveLength(1);
    expect(lent.asked).toEqual(['socket p+a KEY', 'pub p+a ssh-ed25519 AAAA', 'release p+a', 'sweep', 'stopAll']);
  });

  test('the supervisor is made over Git accounts’ own folder, its GitHub host keys and its own refusal', async () => {
    const lent = loan();
    await agents(() => lent.api).sweepLeftovers();
    const options = lent.made[0] as SuperviseOptions;
    expect(options.folder).toBe(folder);
    expect(options.policy.label).toBe('git-accounts');
    expect(options.policy.knownHosts()).toContain('github.com ssh-ed25519');
    expect(options.processes).toBeUndefined();
    expect(options.policy.unavailable()).toMatchObject({ status: 503, code: 'agent_unavailable' });
    expect(await options.programs('ssh-add')).toBe('ssh-add');
  });

  test('a table the caller names reaches the supervisor (a test never signals a real process)', async () => {
    const lent = loan();
    const processes = { list: async () => [], read: async () => undefined, terminate: () => false };
    await new BorrowedAgents({
      lend: () => lent.api,
      spawn,
      clock,
      log: quiet,
      folder,
      programs: async n => n,
      policy: gitAgentPolicy,
      processes,
    }).sweepLeftovers();
    expect(lent.made[0]?.processes).toBe(processes);
  });

  test('Accounts off: nothing was started so nothing is released or swept, and a start refuses in words', async () => {
    const borrowed = agents(() => undefined);
    await borrowed.release('p', 'a');
    await borrowed.sweepLeftovers();
    await borrowed.stopAll();
    for (const start of [
      () => borrowed.socketFor('p', 'a', async () => 'KEY'),
      () => borrowed.publicKeyFile('p', 'a', 'ssh-ed25519 AAAA'),
      () => borrowed.knownHostsFile(),
    ])
      await expect(start()).rejects.toMatchObject({ status: 503, code: 'agent_unavailable' });
    expect(() => borrowed.generateKey('me')).toThrow('could not be started');
  });

  test('Accounts coming up later is picked up on the next ask', async () => {
    const lent = loan();
    let present = false;
    const borrowed = agents(() => (present ? lent.api : undefined));
    await expect(borrowed.knownHostsFile()).rejects.toMatchObject({ status: 503 });
    present = true;
    expect(await borrowed.knownHostsFile()).toBe('/agents/known_hosts');
  });
});
