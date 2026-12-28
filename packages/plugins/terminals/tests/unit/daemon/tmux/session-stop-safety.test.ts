import { expect, test } from 'bun:test';
import { endDoomed, nameDoomed } from '../../../../daemon/adapters/tmux/session-tree-end.ts';
import type { PaneProcessHost } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const owned = 'ferretry-agent-own-1.scope';
const other = 'ferretry-agent-other-1.scope';
const path = (scope: string) => `/fleet/${scope}`;
type Row = { pid: number; start: number; ppid: number; scope: string };

function world(rows: Row[], children: number[] = []) {
  const live = new Map(rows.map(row => [row.pid, row]));
  const signals: string[] = [];
  let protectedPids = [99];
  const host = {
    startOf: async (pid: number) => live.get(pid)?.start,
    processOf: async (pid: number) => live.get(pid),
    ownedProcess: async (pid: number, ferret: string) => {
      const current = live.get(pid);
      return ferret === 'own' && current?.scope === path(owned) ? { ...current } : undefined;
    },
    tree: async (root: number) => ({ kind: 'read', rows: root === 10 ? children.map(pid => live.get(pid)) : [] }),
    protectedPids: async () => protectedPids,
    // The number branch reproduces the old host's unsafe inference from a live pane PID.
    scopeMembers: async (scope: string | number) => {
      const placement = typeof scope === 'number' ? live.get(scope)?.scope : path(scope);
      const members = [...live.values()].filter(row => row.scope === placement).map(row => ({ ...row }));
      return typeof scope === 'number' ? members.map(row => row.pid) : members;
    },
    signal: (pid: number, signal: string) => {
      signals.push(`${signal}:${pid}`);
      live.delete(pid);
      // As the kernel does it: the children of a process that ended have init for a parent.
      for (const child of [...live.values()]) if (child.ppid === pid) live.set(child.pid, { ...child, ppid: 1 });
    },
  } as unknown as PaneProcessHost;
  const name = () => nameDoomed(host, [10], owned);
  const end = async (named: Awaited<ReturnType<typeof name>>) =>
    await endDoomed(host, named, 'fy-own', async () => {}, { stepMs: 0, pollMs: 1 });
  return {
    host,
    live,
    signals,
    name,
    end,
    protect: (pids: number[]) => {
      protectedPids = pids;
    },
  };
}
const row = (pid: number, ppid = 10, scope = owned): Row => ({ pid, ppid, start: pid, scope: path(scope) });

test('MUST 1: a scope sweep cannot re-add descendants pruned under a protected parent outside that scope', async () => {
  const w = world([row(10, 1), row(99, 10, other), row(100, 99), row(101, 100)], [99, 100, 101]);
  await w.end(await w.name());
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('MUST 1: protection that changes after discovery is checked again before each TERM and KILL', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const named = await w.name();
  w.protect([11]);
  await w.end(named);
  expect(w.signals).toEqual(['SIGTERM:10']);
  expect(w.live.has(11)).toBe(true);
});

test('MUST 2: a child in another ferret scope is never signalled', async () => {
  const w = world([row(10, 1), row(11, 10, other), row(77, 1)], [11]);
  await w.end(await w.name());
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:77']);
  expect(w.live.has(11)).toBe(true);
});

test('MUST 2: a recycled pane PID cannot select a second ferret scope', async () => {
  const w = world([row(10, 1, other), row(11, 10, other), row(77, 1)], [11]);
  await w.end(await w.name());
  expect(w.signals).toEqual(['SIGTERM:77']);
  expect(w.live.has(10) && w.live.has(11)).toBe(true);
});

test('MUST 1: a subtree becoming protected after TERM receives no KILL', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  w.host.signal = (pid, signal) => {
    w.signals.push(`${signal}:${pid}`);
    if (pid === 10) {
      w.live.delete(pid);
      w.live.set(11, row(11, 1));
    }
    if (pid === 11 && signal === 'SIGTERM') w.protect([11]);
  };
  await w.end(await w.name());
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
  expect(w.live.has(11)).toBe(true);
});

test('MUST 2: moving to another scope after discovery prevents both signals', async () => {
  const w = world([row(10, 1), row(77, 1)]);
  const named = await w.name();
  w.live.set(77, row(77, 1, other));
  await w.end(named);
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('MUST 3: reuse after scope enumeration never adopts the replacement start', async () => {
  const w = world([row(10, 1), row(77, 1)]);
  const members = w.host.scopeMembers?.bind(w.host);
  if (members === undefined) throw new Error('fixture has no scope reader');
  w.host.scopeMembers = async scope => {
    const captured = await members(scope);
    w.live.set(77, { ...row(77, 1), start: 999 });
    return captured;
  };
  await w.end(await w.name());
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('MUST 3: reading a later target cannot stale an earlier target before its signal', async () => {
  const w = world([row(10, 1), row(77, 1)]);
  const named = await w.name();
  const startOf = w.host.startOf.bind(w.host);
  w.host.startOf = async pid => {
    if (pid === 77) w.live.set(10, { ...row(10, 1), start: 999 });
    return await startOf(pid);
  };
  const processOf = w.host.processOf?.bind(w.host);
  if (processOf === undefined) throw new Error('fixture has no process reader');
  w.host.processOf = async pid => {
    if (pid === 77) w.live.set(10, { ...row(10, 1), start: 999 });
    return await processOf(pid);
  };
  await w.end(named);
  expect(w.signals).toEqual(['SIGTERM:77']);
});

test('R3-1: descendant proof alone never sweeps an orphan or includes a foreign child or protected subtree', async () => {
  const w = world([row(10, 1), row(11, 10, other), row(77, 1), row(99), row(100, 99)], [11, 99, 100]);
  await w.end(await nameDoomed(w.host, [10], undefined, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10']);
  expect([...w.live.keys()]).toEqual([11, 77, 99, 100]);
});

test('R3-1: a descendant recycled between the tree read and its ownership read is never adopted', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const tree = w.host.tree.bind(w.host);
  w.host.tree = async root => {
    const captured = await tree(root);
    w.live.set(11, { ...row(11), start: 999 });
    return captured;
  };
  await w.end(await nameDoomed(w.host, [10], undefined, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('R3-1: moving to a foreign scope or replacing a named descendant prevents its signal', async () => {
  for (const replacement of [row(11, 1, other), { ...row(11, 1), start: 999 }]) {
    const w = world([row(10, 1), row(11)], [11]);
    const named = await nameDoomed(w.host, [10], undefined, 'own');
    w.live.set(11, replacement);
    await w.end(named);
    expect(w.signals).toEqual(['SIGTERM:10']);
  }
});

test('R3-1: losing manager ownership prevents escalation and refuses to report a live process stopped', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const named = await nameDoomed(w.host, [10], undefined, 'own');
  w.host.signal = (pid, signal) => {
    w.signals.push(`${signal}:${pid}`);
    if (pid === 10) {
      w.live.delete(pid);
      w.live.set(11, row(11, 1));
    }
    if (pid === 11) w.host.ownedProcess = async () => undefined;
  };
  await expect(w.end(named)).rejects.toThrow('not stopped');
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
});

/**
 * The stop ends the ferret's main program, and its helper outlives it by a moment. A look in that moment reads the helper with its old
 * parent and then finds no parent: that is "not known". It used to read as "not ours" (no signal went out) and as "gone" (the stop said
 * it was done while the helper ran). Seen on a real server in about 1 of 8 rounds, 2026-12-28.
 */
const parentEnding = (looks: number) => {
  const w = world([row(10, 1), row(12), row(11, 12)], [12, 11]);
  // For this many looks the helper is still read with the parent that has just ended.
  let missing = looks;
  const processOf = w.host.processOf?.bind(w.host);
  if (processOf === undefined) throw new Error('fixture has no process reader');
  w.host.processOf = async pid => {
    const now = await processOf(pid);
    if (w.live.has(12) || missing <= 0) return now;
    if (pid === 12) missing -= 1;
    return pid === 11 && now !== undefined ? { ...now, ppid: 12 } : now;
  };
  return w;
};
const patient = async (w: ReturnType<typeof world>, named: Awaited<ReturnType<typeof nameDoomed>>) =>
  await endDoomed(w.host, named, 'fy-own', async () => {}, { stepMs: 5, pollMs: 1 });

test('A STOP MUST STOP: a helper whose parent ends between two reads still gets its signal', async () => {
  for (const looks of [1, 2, 3, 4, 7]) {
    const w = parentEnding(looks);
    await patient(w, await w.name());
    expect(w.signals).toContain('SIGTERM:11');
    expect(w.signals.filter(signal => signal.endsWith(':11'))).toHaveLength(1);
    expect(w.live.size).toBe(0);
  }
});

test('A STOP MUST STOP: a helper whose parents cannot be read is never said to be gone', async () => {
  const w = parentEnding(Number.POSITIVE_INFINITY);
  await expect(patient(w, await w.name())).rejects.toThrow('pid 11 still runs');
  expect(w.signals).not.toContain('SIGTERM:11');
  expect(w.live.has(11)).toBe(true);
});

test('A STOP MUST STOP: a helper adopted by init or the user manager is not protected by standing below them', async () => {
  for (const adopter of [1, 5]) {
    // This daemon (99), its user manager (5) and init are the protected chain, as on a real computer.
    const w = world([row(10, 1), row(11, adopter)], [11]);
    w.protect([99, 5, 1]);
    await patient(w, await w.name());
    expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
  }
});

test('A STOP MUST STOP: a child of the daemon itself is still never signalled, wherever its parent stands', async () => {
  const w = world([row(10, 1), row(11, 99), row(12, 11)], [11, 12]);
  w.protect([99, 5, 1]);
  await patient(w, await w.name());
  expect(w.signals).toEqual(['SIGTERM:10']);
  expect([...w.live.keys()]).toEqual([11, 12]);
});

test('A STOP MUST STOP: a program the manager could not name at the first look is signalled at a later one, once', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const named = await nameDoomed(w.host, [10], undefined, 'own');
  const ownedProcess = w.host.ownedProcess?.bind(w.host);
  let silent = 2;
  w.host.ownedProcess = async (pid, ferret) => {
    if (pid === 11 && silent > 0) {
      silent -= 1;
      return undefined;
    }
    return await ownedProcess?.(pid, ferret);
  };
  await patient(w, named);
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
});

test('A STOP MUST STOP: a chain of parents without an end is not known: no signal, and never called gone', async () => {
  const chain = Array.from({ length: 70 }, (_, at) => row(200 + at, 201 + at));
  const w = world([row(11, 200), ...chain]);
  const named = [{ pid: 11, start: 11, scope: path(owned) }];
  await expect(patient(w, named)).rejects.toThrow('pid 11 still runs');
  expect(w.signals).toEqual([]);
});

test('A STOP MUST STOP: a program that moved to another group of its ferret while the stop is on is ended there', async () => {
  const moved = 'ferretry-agent-own-2.scope';
  const w = world([row(10, 1), row(11)], [11]);
  w.host.ownedProcess = async (pid, ferret) => {
    const now = w.live.get(pid);
    return ferret === 'own' && now !== undefined && [path(owned), path(moved)].includes(now.scope)
      ? { ...now }
      : undefined;
  };
  const named = await nameDoomed(w.host, [10], owned, 'own');
  w.live.set(11, row(11, 10, moved));
  await patient(w, named);
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
  expect(w.live.size).toBe(0);
});

test('A STOP MUST STOP: a program in a group nobody can place is not signalled, and never said to be gone', async () => {
  for (const place of ['tmux-spawn-1.scope', '']) {
    const w = world([row(10, 1), row(11)], [11]);
    const named = await nameDoomed(w.host, [10], owned, 'own');
    w.live.set(11, { ...row(11, 1), scope: place === '' ? '' : path(place) });
    await expect(patient(w, named)).rejects.toThrow('pid 11 still runs');
    expect(w.signals).toEqual(['SIGTERM:10']);
  }
});

test('A STOP MUST STOP: a read that fails is not a program that ended', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const named = await w.name();
  const failed = async () => await Promise.reject(Object.assign(new Error('too many open files'), { code: 'EMFILE' }));
  w.host.processOf = failed;
  await expect(patient(w, named)).rejects.toThrow('pid 10, 11 still runs');
  expect(w.signals).toEqual([]);
  // Nor may a stop go on with an empty list when it could not even name the pane's program.
  w.host.startOf = async () => undefined;
  await expect(w.name()).rejects.toThrow('too many open files');
});

test('A STOP MUST STOP: where only the start is known (no procfs), a read that fails is not an end either', async () => {
  const w = world([row(10, 1)]);
  const host = {
    ...w.host,
    processOf: undefined,
    startOf: async () => await Promise.reject(new Error('ps did not start')),
  };
  const end = endDoomed(host as never, [{ pid: 10, start: 10 }], 'fy-own', async () => {}, { stepMs: 2, pollMs: 1 });
  await expect(end).rejects.toThrow('pid 10 still runs');
});

test('A STOP MUST STOP: a root whose start could not be read once is named by the second read, with its whole tree', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  w.host.startOf = async () => undefined;
  await w.end(await nameDoomed(w.host, [10], undefined, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
});
