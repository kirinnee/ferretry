import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ChildHandle, Clock, SpawnPort, SpawnResult } from '@ferretry/kernel/contract';
import type { GitAccountId } from '../../contract/index.ts';
import { psAgentProcesses, parsePsListing } from '../../daemon/adapters/agent-processes.ts';
import { agentKey } from '../../daemon/features/ssh-keys/agent-key.ts';
import { BorrowedAgents, gitAgentPolicy } from '../../daemon/lib/key-agents.ts';
import { fakeSshAgents } from '../support/fake-ssh-agents.ts';
import {
  type AgentProcess,
  type AgentProcessTable,
  ownAgentKey,
  sweepLeftoverAgents,
} from '../../daemon/features/ssh-keys/sweep.ts';
import { bareNames, tmpRunFolder } from './run-folder.ts';

const FOLDER = '/fy/state/git-accounts/downloads';
const ME = 1000;
const SELF = 4000;
const quiet = { warn: () => undefined };
const instant: Pick<Clock, 'sleep'> = { sleep: async () => undefined };
const agent = (pid: number, args: string, uid = ME): AgentProcess => ({ pid, uid, args });
const OWN = `ssh-agent -D -a ${FOLDER}/pk-0000000000000077.sock`;

/** A process table over a made-up machine: `terminate` ends a process only when `signalable` says so. */
function machine(initial: readonly AgentProcess[], signalable: (pid: number) => boolean = () => true) {
  let live = [...initial];
  const signalled: number[] = [];
  const table: AgentProcessTable = {
    list: async () => live,
    read: async pid => live.find(entry => entry.pid === pid),
    terminate: pid => {
      signalled.push(pid);
      if (!signalable(pid)) return false;
      live = live.filter(entry => entry.pid !== pid);
      return true;
    },
  };
  return { table, signalled, alive: () => live.map(entry => entry.pid) };
}

describe('which processes are this daemon’s own agents', () => {
  test.each([
    [OWN, 'pk-0000000000000077'],
    [`/usr/bin/ssh-agent -D -a ${FOLDER}/pk-1234567890abcdef.sock`, 'pk-1234567890abcdef'],
  ])('%j is account %j', (args, account) => expect(ownAgentKey(args, FOLDER)).toBe(account as GitAccountId));

  test.each([
    ['the person’s own login agent (a temp folder of its own)', 'ssh-agent -l -a /tmp/ssh-AbCd/agent.1'],
    [
      'an agent of another folder (another install)',
      'ssh-agent -D -a /other/state/git-accounts/downloads/pk-0000000000000077.sock',
    ],
    ['an agent in a folder that only starts with ours', `ssh-agent -D -a ${FOLDER}-b/pk-0000000000000077.sock`],
    ['another prefix in our folder', `ssh-agent -D -a ${FOLDER}/other_77.sock`],
    ['a name that is not an account id', `ssh-agent -D -a ${FOLDER}/gha_x.sock`],
    ['a path that climbs out', `ssh-agent -D -a ${FOLDER}/../pk-0000000000000077.sock`],
    ['a path below a subfolder', `ssh-agent -D -a ${FOLDER}/sub/pk-0000000000000077.sock`],
    ['another flag set', `ssh-agent -a ${FOLDER}/pk-0000000000000077.sock`],
    ['extra words after the socket', `${OWN} -x`],
    ['another program with the same words', `not-ssh-agent -D -a ${FOLDER}/pk-0000000000000077.sock`],
    ['a shell that merely mentions it', `sh -c ${OWN}`],
    ['an empty line', ''],
  ])('%s is not', (_name, args) => expect(ownAgentKey(args, FOLDER)).toBeUndefined());
});

describe('the boot sweep (fake processes)', () => {
  test('an agent for an unregistered provider is left alone: no signal, its socket stays', async () => {
    const stranger = agent(10, `ssh-agent -D -a ${FOLDER}/personal-77.sock`);
    const world = machine([stranger]);
    const removed: string[] = [];
    expect(
      await sweepLeftoverAgents({
        leftovers: { table: world.table, uid: ME, self: SELF },
        folder: FOLDER,
        remove: async name => void removed.push(name),
        clock: instant,
        log: quiet,
      }),
    ).toBe(0);
    expect(world.signalled).toEqual([]);
    expect(world.alive()).toEqual([10]);
    expect(removed).toEqual([]);
  });

  const sweep = (table: AgentProcessTable, removed: string[] = [], uid = ME) =>
    sweepLeftoverAgents({
      leftovers: { table, uid, self: SELF },
      folder: FOLDER,
      remove: async name => void removed.push(name),
      clock: instant,
      log: quiet,
    });

  test('a stale socket plus a live agent: the agent is ended by pid and its socket removed', async () => {
    const world = machine([agent(5001, OWN)]);
    const removed: string[] = [];
    expect(await sweep(world.table, removed)).toBe(1);
    expect(world.signalled).toEqual([5001]);
    expect(world.alive()).toEqual([]);
    expect(removed).toEqual(['pk-0000000000000077.sock']);
  });

  test('only this folder, this prefix, this uid: every other process is untouched', async () => {
    const world = machine([
      agent(5001, OWN),
      agent(5002, OWN, ME + 1),
      agent(5003, 'ssh-agent -D -a /other/state/git-accounts/downloads/pk-0000000000000077.sock'),
      agent(5004, `ssh-agent -D -a ${FOLDER}/other_1.sock`),
      agent(5005, 'ssh-agent -l -a /tmp/ssh-AbCd/agent.9'),
      agent(5006, 'sleep 300'),
      agent(1, OWN),
      agent(SELF, OWN),
      agent(5007, `/usr/bin/ssh-agent -D -a ${FOLDER}/pk-0000000000000088.sock`),
    ]);
    const removed: string[] = [];
    expect(await sweep(world.table, removed)).toBe(2);
    expect(world.signalled.sort()).toEqual([5001, 5007]);
    expect(world.alive().sort()).toEqual([1, SELF, 5002, 5003, 5004, 5005, 5006]);
    expect(removed.sort()).toEqual(['pk-0000000000000077.sock', 'pk-0000000000000088.sock']);
  });

  test('a daemon with no uid (-1) matches nobody', async () => {
    const world = machine([agent(5001, OWN)]);
    expect(await sweep(world.table, [], -1)).toBe(0);
    expect(world.signalled).toEqual([]);
  });

  test('nothing left behind: nothing signalled, nothing removed', async () => {
    const world = machine([agent(5006, 'sleep 300')]);
    const removed: string[] = [];
    expect(await sweep(world.table, removed)).toBe(0);
    expect(world.signalled).toEqual([]);
    expect(removed).toEqual([]);
  });

  test('a process list that cannot be read ends the sweep: nothing is guessed', async () => {
    const warned: string[] = [];
    const table: AgentProcessTable = {
      list: async () => undefined,
      read: async () => undefined,
      terminate: () => {
        throw new Error('must not signal');
      },
    };
    const swept = await sweepLeftoverAgents({
      leftovers: { table, uid: ME, self: SELF },
      folder: FOLDER,
      remove: async () => {
        throw new Error('must not remove');
      },
      clock: instant,
      log: { warn: message => void warned.push(message) },
    });
    expect(swept).toBe(0);
    expect(warned).toHaveLength(1);
  });

  test('a table that throws never throws out of the sweep', async () => {
    const table: AgentProcessTable = {
      list: async () => {
        throw new Error('boom');
      },
      read: async () => undefined,
      terminate: () => false,
    };
    await expect(sweep(table)).resolves.toBe(0);
  });

  test('the killed agent is waited for: its socket is removed only after it has exited', async () => {
    let lists = 0;
    const events: string[] = [];
    const table: AgentProcessTable = {
      // The agent is still listed on the first look after the signal, and gone on the next.
      list: async () => (++lists <= 2 ? [agent(5001, OWN)] : []),
      read: async () => agent(5001, OWN),
      terminate: pid => (events.push(`terminate ${String(pid)}`), true),
    };
    await sweepLeftoverAgents({
      leftovers: { table, uid: ME, self: SELF },
      folder: FOLDER,
      remove: async name => void events.push(`remove ${name}`),
      clock: { sleep: async () => void events.push('wait') },
      log: quiet,
    });
    expect(events).toEqual(['terminate 5001', 'wait', 'remove pk-0000000000000077.sock']);
  });

  test('a process that refuses the signal is not claimed as ended', async () => {
    const world = machine([agent(5001, OWN)], () => false);
    // Still listed afterwards, so the wait runs to its end (the clock is instant here).
    expect(await sweep(world.table)).toBe(0);
    expect(world.signalled).toEqual([5001]);
  });
});

describe('the borrower ends leftovers BEFORE its first agent starts (boot)', () => {
  const ID = agentKey('proj', 'acct');
  const result = (exitCode: number): SpawnResult => ({ exitCode, signal: null, stdout: '', stderr: '' });

  test('socketFor (what warm asks for) sweeps once, first; a second account does not sweep again', async () => {
    const folder = tmpRunFolder();
    try {
      writeFileSync(`${folder.path}/${ID}.sock`, 'stale');
      writeFileSync(`${folder.path}/someone-else.sock`, 'not ours');
      const events: string[] = [];
      const own = `ssh-agent -D -a ${folder.path}/${ID}.sock`;
      let live = [agent(5001, own), agent(5002, `ssh-agent -D -a /elsewhere/${ID}.sock`)];
      const table: AgentProcessTable = {
        list: async () => live,
        read: async pid => live.find(entry => entry.pid === pid),
        terminate: pid => {
          events.push(
            `terminate ${String(pid)} stale-socket-present=${String(existsSync(`${folder.path}/${ID}.sock`))}`,
          );
          live = live.filter(entry => entry.pid !== pid);
          return true;
        },
      };
      const empty = () => new ReadableStream<Uint8Array>({ start: c => c.close() });
      const tools: Pick<SpawnPort, 'run' | 'start'> = {
        run: async (_program, args) => result(args[0] === '-' ? 0 : 1),
        start: (): ChildHandle => {
          events.push('start');
          let end: (code: number) => void = () => undefined;
          return {
            pid: 9,
            stdout: empty(),
            stderr: empty(),
            write: () => undefined,
            kill: () => end(0),
            exited: new Promise<number>(resolve => {
              end = resolve;
            }),
            pipes: [],
            closePipes: () => undefined,
          };
        },
      };
      const supervisor = new BorrowedAgents({
        lend: () => fakeSshAgents(),
        spawn: tools,
        clock: { after: () => () => undefined, sleep: async () => undefined },
        log: quiet,
        folder,
        programs: bareNames,
        policy: gitAgentPolicy,
        processes: table,
        uid: ME,
        self: SELF,
      });
      expect(await supervisor.socketFor('proj', 'acct', async () => 'key')).toBe(`${folder.path}/${ID}.sock`);
      expect(await supervisor.socketFor('proj', 'other', async () => 'key')).toBe(
        `${folder.path}/${agentKey('proj', 'other')}.sock`,
      );
      // The stale agent was ended (while its socket was still there), then the new one started; the other folder's agent stays.
      expect(events).toEqual(['terminate 5001 stale-socket-present=true', 'start', 'start']);
      expect(live.map(entry => entry.pid)).toEqual([5002]);
      // Our stale socket file was replaced by the sweep's removal (the fake agent never binds a new one) and a stranger's stays.
      expect(existsSync(`${folder.path}/${ID}.sock`)).toBe(false);
      expect(existsSync(`${folder.path}/someone-else.sock`)).toBe(true);
      await supervisor.stopAll();
    } finally {
      folder.destroy();
    }
  });
});

describe('the pid is read again just before the signal (pid reuse)', () => {
  const sweep = (table: AgentProcessTable) =>
    sweepLeftoverAgents({
      leftovers: { table, uid: ME, self: SELF },
      folder: FOLDER,
      remove: async () => undefined,
      clock: instant,
      log: quiet,
    });
  const withRead = (now: AgentProcess | undefined) => {
    const signalled: number[] = [];
    const table: AgentProcessTable = {
      list: async () => [agent(5001, OWN)],
      read: async () => now,
      terminate: pid => (signalled.push(pid), true),
    };
    return { table, signalled };
  };

  test.each([
    ['the pid is gone', undefined],
    ['the pid now runs another program', agent(5001, 'sleep 300')],
    ['the pid now runs another agent line', agent(5001, `ssh-agent -D -a ${FOLDER}/pk-0000000000000099.sock`)],
    ['the pid now belongs to another user', agent(5001, OWN, ME + 1)],
  ])('%s: it is NOT signalled', async (_name, now) => {
    const { table, signalled } = withRead(now);
    expect(await sweep(table)).toBe(0);
    expect(signalled).toEqual([]);
  });

  test('still the same agent of this uid: it is signalled', async () => {
    const { table, signalled } = withRead(agent(5001, OWN));
    expect(await sweep(table)).toBe(1);
    expect(signalled).toEqual([5001]);
  });
});

describe('the table is read without running ps on Linux, and with an absolute system ps elsewhere', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const tmp = () => {
    const root = mkdtempSync(`${tmpdir()}/e6-fake-`);
    roots.push(root);
    return root;
  };
  const neverRun = (calls: string[]): Pick<SpawnPort, 'run'> => ({
    run: async program => {
      calls.push(program);
      throw new Error('nothing may be run');
    },
  });

  test('Linux lists /proc entries (numeric names, a real command line, a plain uid) and runs nothing', async () => {
    const proc = tmp();
    const put = (pid: string, cmdline: string, uids: string) => {
      mkdirSync(`${proc}/${pid}`);
      writeFileSync(`${proc}/${pid}/cmdline`, cmdline);
      writeFileSync(`${proc}/${pid}/status`, `Name:\tx\nUid:\t${uids}\nGid:\t1\t1\t1\t1\n`);
    };
    put('4242', 'ssh-agent\0-D\0-a\0/my folder/pk-0000000000000007.sock\0', '1000\t1000\t1000\t1000');
    put('4243', '', '1000\t1000\t1000\t1000');
    put('4244', 'su\0-c\0x\0', '1000\t0\t0\t0');
    mkdirSync(`${proc}/self`);
    const calls: string[] = [];
    const table = psAgentProcesses(neverRun(calls), { platform: 'linux', procRoot: proc });
    expect(await table.list()).toEqual([
      { pid: 4242, uid: 1000, args: 'ssh-agent -D -a /my folder/pk-0000000000000007.sock' },
    ]);
    expect(await table.read(4242)).toEqual({
      pid: 4242,
      uid: 1000,
      args: 'ssh-agent -D -a /my folder/pk-0000000000000007.sock',
    });
    expect(await table.read(4244)).toBeUndefined();
    expect(await table.read(9999)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('Linux with no /proc answers undefined, never a ps', async () => {
    const calls: string[] = [];
    const table = psAgentProcesses(neverRun(calls), { platform: 'linux', procRoot: `${tmp()}/missing` });
    expect(await table.list()).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('macOS runs only an absolute system ps, never the bare name', async () => {
    const root = tmp();
    writeFileSync(`${root}/ps`, '#!/bin/sh\n');
    chmodSync(`${root}/ps`, 0o755);
    const runs: string[] = [];
    const table = psAgentProcesses(
      {
        run: async program => {
          runs.push(program);
          return {
            exitCode: 0,
            signal: null,
            stdout: ' 77 501 ssh-agent -D -a /x/pk-0000000000000001.sock\n',
            stderr: '',
          };
        },
      },
      { platform: 'darwin', systemPs: [`${root}/missing-ps`, `${root}/ps`] },
    );
    expect(await table.list()).toEqual([{ pid: 77, uid: 501, args: 'ssh-agent -D -a /x/pk-0000000000000001.sock' }]);
    expect(await table.read(77)).toEqual({ pid: 77, uid: 501, args: 'ssh-agent -D -a /x/pk-0000000000000001.sock' });
    expect(runs).toEqual([`${root}/ps`, `${root}/ps`]);
  });

  test('macOS with no system ps fails closed: undefined, nothing run', async () => {
    const calls: string[] = [];
    const table = psAgentProcesses(neverRun(calls), { platform: 'darwin', systemPs: [`${tmp()}/nope`] });
    expect(await table.list()).toBeUndefined();
    expect(await table.read(77)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test('a pid of 0 or 1 is never signalled, and a signal that throws answers false', () => {
    const sent: number[] = [];
    const table = psAgentProcesses(neverRun([]), {
      platform: 'linux',
      kill: pid => {
        sent.push(pid);
        if (pid === 9) throw new Error('ESRCH');
      },
    });
    expect([
      table.terminate(0),
      table.terminate(1),
      table.terminate(-5),
      table.terminate(9),
      table.terminate(10),
    ]).toEqual([false, false, false, false, true]);
    expect(sent).toEqual([9, 10]);
  });
});

describe('ps parsing', () => {
  test('pid, uid and the whole command line, spaces kept; lines that are not three columns are skipped', () => {
    expect(
      parsePsListing(
        [
          '    1     0 /sbin/init splash',
          ' 4242  1000 ssh-agent -D -a /my folder/pk-0000000000000007.sock  ',
          'garbage',
          '',
          '  77 1000',
        ].join('\n'),
      ),
    ).toEqual([
      { pid: 1, uid: 0, args: '/sbin/init splash' },
      { pid: 4242, uid: 1000, args: 'ssh-agent -D -a /my folder/pk-0000000000000007.sock' },
    ]);
  });
});

// The two cases that need real processes (the real `/proc` listing with a real SIGTERM, and a `ps` planted earlier on PATH)
// are tests/integration/daemon/agents-sweep-real.test.ts.
