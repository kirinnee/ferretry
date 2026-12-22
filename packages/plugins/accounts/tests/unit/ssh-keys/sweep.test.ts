import { describe, expect, test } from 'bun:test';
import {
  type AgentProcess,
  type AgentProcessTable,
  ownAgentKey,
  sweepLeftoverAgents,
} from '../../../daemon/lib/ssh-agents/sweep.ts';

const FOLDER = '/home/o/.ferretry/state/accounts/downloads';
const NAME = 'ak-0123456789abcdef';
const agent = (pid: number, over: Partial<AgentProcess> = {}): AgentProcess => ({
  pid,
  uid: 1000,
  args: `/usr/bin/ssh-agent -D -a ${FOLDER}/${NAME}.sock`,
  ...over,
});

/** A process table where terminating a pid removes it, as a real exit does. */
function table(initial: AgentProcess[], options: { unreadable?: boolean; stubborn?: boolean; swap?: boolean } = {}) {
  let live = [...initial];
  const terminated: number[] = [];
  const port: AgentProcessTable = {
    list: async () => (options.unreadable === true ? undefined : live),
    read: async pid => {
      const found = live.find(each => each.pid === pid);
      return options.swap === true && found !== undefined ? { ...found, args: 'sleep 100' } : found;
    },
    terminate: pid => {
      terminated.push(pid);
      if (options.stubborn !== true) live = live.filter(each => each.pid !== pid);
      return true;
    },
  };
  return { port, terminated };
}

const run = async (t: ReturnType<typeof table>, uid = 1000) => {
  const removed: string[] = [];
  const warned: string[] = [];
  const ended = await sweepLeftoverAgents({
    leftovers: { table: t.port, uid, self: 50 },
    folder: FOLDER,
    remove: async name => void removed.push(name),
    clock: { sleep: async () => undefined },
    log: { warn: message => void warned.push(message) },
  });
  return { ended, removed, warned };
};

describe('the agents an SSH key account’s daemon left behind', () => {
  test('knows exactly its own agent: this folder, an ak- name, ssh-agent', () => {
    expect(ownAgentKey(`/usr/bin/ssh-agent -D -a ${FOLDER}/${NAME}.sock`, FOLDER)).toBe(NAME);
    expect(ownAgentKey(`ssh-agent -D -a ${FOLDER}/${NAME}.sock`, FOLDER)).toBe(NAME);
    for (const other of [
      `/usr/bin/ssh-agent -D -a ${FOLDER}/pk-0123456789abcdef.sock`,
      `/usr/bin/ssh-agent -D -a ${FOLDER}/../${NAME}.sock`,
      `/usr/bin/ssh-agent -D -a /tmp/${NAME}.sock`,
      `/usr/bin/ssh-agent -a ${FOLDER}/${NAME}.sock`,
      `/usr/bin/other -D -a ${FOLDER}/${NAME}.sock`,
      'ssh-agent',
    ])
      expect(ownAgentKey(other, FOLDER)).toBeUndefined();
  });

  test('ends its own and removes their sockets; a stranger’s agent, another user’s, this daemon and pid 1 are left alone', async () => {
    const t = table([
      agent(100),
      agent(101, { uid: 999 }),
      agent(102, { args: '/usr/bin/ssh-agent -l' }),
      agent(1),
      agent(50),
    ]);
    const done = await run(t);
    expect(done.ended).toBe(1);
    expect(t.terminated).toEqual([100]);
    expect(done.removed).toEqual([`${NAME}.sock`]);
    expect(done.warned).toEqual(['accounts: an agent left behind by an earlier run was stopped']);
  });

  test('a pid whose command line changed since the listing is left alone', async () => {
    const t = table([agent(100)], { swap: true });
    expect((await run(t)).ended).toBe(0);
    expect(t.terminated).toEqual([]);
  });

  test('nothing to do is nothing; a table that cannot be read warns and signals nothing', async () => {
    expect((await run(table([]))).ended).toBe(0);
    const unreadable = table([agent(100)], { unreadable: true });
    const done = await run(unreadable);
    expect(done.ended).toBe(0);
    expect(done.warned[0]).toContain('could not be read');
    expect(unreadable.terminated).toEqual([]);
  });

  test('an agent that will not go is waited for a while and then reported as ended anyway (it was signalled)', async () => {
    const t = table([agent(100)], { stubborn: true });
    expect((await run(t)).ended).toBe(1);
  });

  test('a failure while sweeping is a warning, never a throw', async () => {
    const broken: AgentProcessTable = {
      list: async () => {
        throw new Error('ps blew up');
      },
      read: async () => undefined,
      terminate: () => false,
    };
    const warned: string[] = [];
    const ended = await sweepLeftoverAgents({
      leftovers: { table: broken, uid: 1, self: 2 },
      folder: FOLDER,
      remove: async () => undefined,
      clock: { sleep: async () => undefined },
      log: { warn: message => void warned.push(message) },
    });
    expect(ended).toBe(0);
    expect(warned).toEqual(['accounts: agents left by an earlier run could not be swept']);
  });
});

test('a restart ends per-grant agents too, so a forgotten grant cannot survive a later stop or archive', async () => {
  const args = `/usr/bin/ssh-agent -d -a ${FOLDER}/sg-Ab12Cd/agent.sock -t 28800`;
  expect(ownAgentKey(args, FOLDER)).toBe('sg-Ab12Cd/agent');
  const t = table([agent(100, { args }), agent(101, { args, uid: 999 })]);
  expect((await run(t)).ended).toBe(1);
  expect(t.terminated).toEqual([100]);
  for (const other of [
    args.replace('28800', '28801'),
    args.replace('/sg-Ab12Cd/', '/../sg-Ab12Cd/'),
    args.replace(' -t 28800', ''),
    `${args} extra`,
  ])
    expect(ownAgentKey(other, FOLDER)).toBeUndefined();
});
