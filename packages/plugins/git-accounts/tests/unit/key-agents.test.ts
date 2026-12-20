import { describe, expect, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import type { AgentKey, SshAgentsApi, SshAgentSupervisor, SuperviseOptions } from '@ferretry/plugin-accounts/contract';
import { agentKey } from '../../daemon/features/ssh-keys/agent-key.ts';
import type { AgentProcess, AgentProcessTable } from '../../daemon/features/ssh-keys/sweep.ts';
import { BorrowedAgents, gitAgentPolicy } from '../../daemon/lib/key-agents.ts';
import { bareNames, tmpRunFolder } from './run-folder.ts';

const folder = tmpRunFolder();
const quiet = { warn: () => undefined };
const clock = { after: () => () => undefined, sleep: async () => undefined };
const spawn = {
  run: async () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
  start: () => {
    throw new Error('unused');
  },
};
const ME = 1000;
const SELF = 4000;
const NAME = agentKey('p', 'a');

/** A process table over a made-up machine: SIGTERM ends a process at once. */
function machine(initial: readonly AgentProcess[]) {
  let live = [...initial];
  const events: string[] = [];
  const table: AgentProcessTable = {
    list: async () => live,
    read: async pid => live.find(entry => entry.pid === pid),
    terminate: pid => {
      events.push(`terminate ${String(pid)}`);
      live = live.filter(entry => entry.pid !== pid);
      return true;
    },
  };
  return { table, events, alive: () => live.map(entry => entry.pid) };
}
const idle = machine([]).table;

/** Accounts' loan, recording what it was asked. */
function loan(events: string[] = []) {
  const made: SuperviseOptions[] = [];
  const supervisor: SshAgentSupervisor = {
    socketFor: async (id: AgentKey, read) => {
      events.push(`socket ${id} ${String(await read())}`);
      return `/agents/${id}.sock`;
    },
    stop: () => undefined,
    release: async id => void events.push(`release ${id}`),
    stopAll: async () => void events.push('stopAll'),
    socketPath: id => `/agents/${id}.sock`,
    publicKeyFile: async (id, pub) => {
      events.push(`pub ${id} ${pub}`);
      return `/agents/${id}.pub`;
    },
    knownHostsFile: async () => '/agents/known_hosts',
  };
  const api: SshAgentsApi = {
    supervise: options => {
      made.push(options);
      return supervisor;
    },
    generateKey: comment => ({ privateKey: 'private', publicKey: `pub ${comment}`, fingerprint: 'SHA256:x' }),
  };
  return { api, events, made };
}

const agents = (lend: () => SshAgentsApi | undefined, table: AgentProcessTable = idle, where = folder) =>
  new BorrowedAgents({
    lend,
    spawn,
    clock,
    log: quiet,
    folder: where,
    programs: bareNames,
    policy: gitAgentPolicy,
    processes: table,
    uid: ME,
    self: SELF,
  });

describe('Git accounts borrows Accounts’ one supervisor', () => {
  test('the pair is named by Git accounts itself, and one supervisor serves every call', async () => {
    const lent = loan();
    const borrowed = agents(() => lent.api);
    expect(await borrowed.socketFor('p', 'a', async () => 'KEY')).toBe(`/agents/${NAME}.sock`);
    expect(await borrowed.publicKeyFile('p', 'a', 'ssh-ed25519 AAAA')).toBe(`/agents/${NAME}.pub`);
    expect(await borrowed.knownHostsFile()).toBe('/agents/known_hosts');
    await borrowed.release('p', 'a');
    await borrowed.stopAll();
    expect(borrowed.generateKey('me').publicKey).toBe('pub me');
    expect(lent.made).toHaveLength(1);
    expect(lent.events).toEqual([
      `socket ${NAME} KEY`,
      `pub ${NAME} ssh-ed25519 AAAA`,
      `release ${NAME}`,
      'stopAll',
    ]);
  });

  test('the supervisor is made over Git accounts’ own folder, its GitHub host keys and its own refusal; no process table goes with it', async () => {
    const lent = loan();
    await agents(() => lent.api).knownHostsFile();
    const options = lent.made[0] as SuperviseOptions;
    expect(options.folder).toBe(folder);
    expect(options.policy.label).toBe('git-accounts');
    expect(options.policy.knownHosts()).toContain('github.com ssh-ed25519');
    expect(Object.keys(options).sort()).toEqual(['clock', 'folder', 'log', 'policy', 'programs', 'spawn']);
    expect(options.policy.unavailable()).toMatchObject({ status: 503, code: 'agent_unavailable' });
    expect(await options.programs('ssh-add')).toBe('ssh-add');
  });

  test('Accounts off: a start refuses in words, and nothing else throws', async () => {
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

  test('Accounts going down after a loan refuses new work but release and shutdown still use the owning supervisor', async () => {
    const lent = loan();
    let present = true;
    let reads = 0;
    const borrowed = agents(() => (present ? lent.api : undefined));
    expect(await borrowed.socketFor('p', 'a', async () => 'KEY')).toBe(`/agents/${NAME}.sock`);

    present = false;
    for (const start of [
      () =>
        borrowed.socketFor('p', 'b', async () => {
          reads += 1;
          return 'UNREAD KEY';
        }),
      () => borrowed.socketFor('p', 'a', async () => 'KEY'),
      () => borrowed.publicKeyFile('p', 'b', 'ssh-ed25519 AAAA'),
      () => borrowed.knownHostsFile(),
    ])
      await expect(start()).rejects.toMatchObject({ status: 503, code: 'agent_unavailable' });
    expect(() => borrowed.generateKey('me')).toThrow('could not be started');
    expect(reads).toBe(0);

    await borrowed.release('p', 'a');
    await borrowed.stopAll();
    expect(lent.made).toHaveLength(1);
    expect(lent.events).toEqual([`socket ${NAME} KEY`, `release ${NAME}`, 'stopAll']);
  });
});

describe('an unclean exit is cleaned up at the next boot, with or without Accounts', () => {
  /** The files and the process a SIGKILLed daemon left: an agent holding the pair's key behind its stable socket. */
  const leftBehind = () => {
    const where = tmpRunFolder();
    writeFileSync(`${where.path}/${NAME}.sock`, 'stale');
    writeFileSync(`${where.path}/${NAME}.pub`, 'ssh-ed25519 AAAA\n');
    writeFileSync(`${where.path}/someone-else.sock`, 'not ours');
    return {
      where,
      world: machine([
        { pid: 5001, uid: ME, args: `ssh-agent -D -a ${where.path}/${NAME}.sock` },
        { pid: 5002, uid: ME, args: `ssh-agent -D -a /elsewhere/${NAME}.sock` },
      ]),
    };
  };

  test('Accounts OFF at the restart: the boot sweep still ends the agent and removes its socket; a stranger is untouched', async () => {
    const { where, world } = leftBehind();
    try {
      await agents(() => undefined, world.table, where).sweepLeftovers();
      expect(world.events).toEqual(['terminate 5001']);
      expect(world.alive()).toEqual([5002]);
      expect(existsSync(`${where.path}/${NAME}.sock`)).toBe(false);
      expect(existsSync(`${where.path}/someone-else.sock`)).toBe(true);
    } finally {
      where.destroy();
    }
  });

  test('Accounts OFF at the restart: unlinking the project still ends the agent holding its key and removes its files', async () => {
    const { where, world } = leftBehind();
    try {
      await agents(() => undefined, world.table, where).release('p', 'a');
      // The release itself sweeps first (nothing else may have), so the leftover is gone even if boot never swept.
      expect(world.alive()).toEqual([5002]);
      expect(existsSync(`${where.path}/${NAME}.sock`)).toBe(false);
      expect(existsSync(`${where.path}/${NAME}.pub`)).toBe(false);
      expect(existsSync(`${where.path}/someone-else.sock`)).toBe(true);
    } finally {
      where.destroy();
    }
  });

  test('Accounts ON: the sweep runs ONCE and BEFORE the first agent starts or is released', async () => {
    const { where, world } = leftBehind();
    try {
      const lent = loan(world.events);
      const borrowed = agents(() => lent.api, world.table, where);
      await borrowed.socketFor('p', 'a', async () => 'KEY');
      await borrowed.socketFor('p', 'b', async () => 'KEY');
      await borrowed.release('p', 'a');
      expect(world.events).toEqual([
        'terminate 5001',
        `socket ${NAME} KEY`,
        `socket ${agentKey('p', 'b')} KEY`,
        `release ${NAME}`,
      ]);
    } finally {
      where.destroy();
    }
  });

  test('a restart through Accounts off and back on: leftovers are gone before the first agent of the new run', async () => {
    const { where, world } = leftBehind();
    try {
      const lent = loan(world.events);
      let present = false;
      const borrowed = agents(() => (present ? lent.api : undefined), world.table, where);
      await borrowed.sweepLeftovers();
      present = true;
      await borrowed.socketFor('p', 'a', async () => 'KEY');
      expect(world.events).toEqual(['terminate 5001', `socket ${NAME} KEY`]);
    } finally {
      where.destroy();
    }
  });
});
