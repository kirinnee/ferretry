import { expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { SessionStop } from '../../../../daemon/adapters/tmux/session-stop.ts';
import { endDoomed, nameDoomed, withoutTwins } from '../../../../daemon/adapters/tmux/session-tree-end.ts';
import type { PaneProcessHost } from '../../../../daemon/adapters/tmux/tmux-runner.ts';

const owned = 'ferretry-agent-own-1.scope';
const other = 'ferretry-agent-other-1.scope';
const path = (scope: string) => `/fleet/${scope}`;
type Row = { pid: number; start: number; ppid: number; scope: string; argv?: string };

function world(rows: Row[], children: number[] = []) {
  const live = new Map(rows.map(row => [row.pid, row]));
  const signals: string[] = [];
  let protectedPids = [99];
  const host = {
    startOf: async (pid: number) => live.get(pid)?.start,
    processOf: async (pid: number) => live.get(pid),
    commandOf: async (pid: number) => live.get(pid)?.argv,
    ownedProcess: async (pid: number, ferret: string) => {
      const current = live.get(pid);
      return ferret === 'own' && current?.scope === path(owned) ? { ...current } : undefined;
    },
    tree: async (root: number) => ({
      kind: 'read',
      rows: root === 10 ? children.flatMap(pid => live.get(pid) ?? []) : [],
    }),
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

test('A STOP MUST STOP: a program below the pane that moves itself to a group of its own meanwhile is ended there', async () => {
  for (const place of ['run-1.scope', '']) {
    const w = world([row(10, 1), row(11)], [11]);
    const named = await nameDoomed(w.host, [10], owned, 'own');
    w.live.set(11, { ...row(11, 1), scope: place === '' ? '' : path(place) });
    await patient(w, named);
    expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
    expect(w.live.size).toBe(0);
  }
});

test('A STOP MUST STOP: a program known by its group alone that left it is not signalled, and never said to be gone', async () => {
  const w = world([row(10, 1), row(77, 1)]);
  const named = await nameDoomed(w.host, [10], owned, 'own');
  w.live.set(77, { ...row(77, 1), scope: path('run-1.scope') });
  await expect(patient(w, named)).rejects.toThrow('pid 77 still runs');
  expect(w.signals).toEqual(['SIGTERM:10']);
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

/** Limits off, or the moment tmux took the pane: no process stands in a group the manager can call this ferret's. */
const inGroup = (pid: number, ppid: number, group: string): Row => ({ pid, ppid, start: pid, scope: `/user/${group}` });

test('A STOP MUST STOP, LIMITS OFF: what stands below the pane in the pane’s own group is ended', async () => {
  for (const group of ['tmux-spawn-a.scope', 'tmux.service', '']) {
    const w = world([inGroup(10, 1, group), inGroup(11, 10, group), inGroup(12, 11, group)], [11, 12]);
    const named = await nameDoomed(w.host, [10], undefined, 'own');
    await patient(w, named);
    expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11', 'SIGTERM:12']);
    expect(w.live.size).toBe(0);
  }
});

test('A STOP MUST STOP, LIMITS OFF: a second ferret in the very same group is not touched', async () => {
  const shared = 'ferretry-tmux-1.scope';
  const w = world(
    [inGroup(10, 5, shared), inGroup(11, 10, shared), inGroup(20, 5, shared), inGroup(21, 20, shared)],
    [11],
  );
  await patient(w, await nameDoomed(w.host, [10], undefined, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
  expect([...w.live.keys()]).toEqual([20, 21]);
});

test('A STOP MUST STOP: a program left in the group tmux made, while its pane went back to the ferret’s, is ended too', async () => {
  const w = world([row(10, 1), inGroup(11, 10, 'tmux-spawn-a.scope')], [11]);
  await patient(w, await nameDoomed(w.host, [10], owned, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
});

test('A STOP MUST STOP: a pane that tmux takes into its own group while the stop is on is the same program still', async () => {
  const w = world([row(10, 1)]);
  const named = await nameDoomed(w.host, [10], owned, 'own');
  w.live.set(10, inGroup(10, 1, 'tmux-spawn-a.scope'));
  await patient(w, named);
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('A STOP MUST STOP: a program below the pane that had put itself in a group of its own is ended with what it started', async () => {
  const w = world(
    [row(10, 1), inGroup(11, 10, 'run-1.scope'), inGroup(12, 11, 'run-1.scope'), row(13, 10, other)],
    [11, 12, 13],
  );
  await patient(w, await nameDoomed(w.host, [10], owned, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11', 'SIGTERM:12']);
  expect([...w.live.keys()]).toEqual([13]);
});

test('A STOP MUST STOP: a pane number given to another process while its tree is read names no stranger', async () => {
  const w = world([row(10, 1, other), inGroup(11, 10, 'tmux-spawn-b.scope')], [11]);
  const tree = w.host.tree.bind(w.host);
  w.live.set(10, inGroup(10, 1, 'tmux-spawn-a.scope'));
  w.host.tree = async root => {
    const rows = await tree(root);
    w.live.set(10, { ...inGroup(10, 1, 'tmux-spawn-b.scope'), start: 999 });
    return rows;
  };
  expect(await nameDoomed(w.host, [10], undefined, 'own')).toEqual([]);
});

const withLater = async (w: ReturnType<typeof world>, scope: string | undefined) => {
  const named = await nameDoomed(w.host, [10], scope, 'own');
  await endDoomed(
    w.host,
    named,
    'fy-own',
    async () => {},
    { stepMs: 5, pollMs: 1 },
    async roots => await nameDoomed(w.host, roots, scope, 'own'),
  );
};

test('A STOP MUST STOP: what the agent started after the naming is found in the group, and ended', async () => {
  const w = world([row(10, 1)]);
  const signal = w.host.signal;
  w.host.signal = (pid, how) => {
    signal(pid, how);
    if (pid === 10) w.live.set(78, row(78, 1));
  };
  await withLater(w, owned);
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGKILL:78']);
  expect(w.live.size).toBe(0);
});

test('A STOP MUST STOP, LIMITS OFF: what a named program started after the naming is found below it, and ended', async () => {
  const group = 'tmux-spawn-a.scope';
  const w = world([inGroup(10, 1, group), inGroup(11, 10, group)], [11]);
  const tree = w.host.tree.bind(w.host);
  w.host.tree = async root =>
    root === 11 && w.live.has(12)
      ? ({ kind: 'read', rows: [w.live.get(12)] } as unknown as Awaited<ReturnType<typeof tree>>)
      : await tree(root);
  const signal = w.host.signal;
  w.host.signal = (pid, how) => {
    if (pid === 11 && how === 'SIGTERM') {
      w.signals.push(`${how}:${pid}`);
      w.live.set(12, inGroup(12, 11, group));
    } else signal(pid, how);
  };
  await withLater(w, undefined);
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11', 'SIGKILL:11', 'SIGKILL:12']);
  expect(w.live.size).toBe(0);
});

test('A STOP MUST STOP: an agent that never stops starting programs is said, and the looking has an end', async () => {
  const w = world([row(10, 1)]);
  const signal = w.host.signal;
  let next = 100;
  w.host.signal = (pid, how) => {
    signal(pid, how);
    next += 1;
    w.live.set(next, row(next, 1));
  };
  await expect(withLater(w, owned)).rejects.toThrow('still runs');
  expect(w.signals.length).toBeLessThan(10);
});

test('A STOP MUST STOP: without a procfs, a pane whose start cannot be read stops the stop, never the list', async () => {
  const w = world([row(10, 1)]);
  const host = {
    ...w.host,
    processOf: undefined,
    startOf: async () => await Promise.reject(new Error('ps did not start')),
  };
  await expect(nameDoomed(host as never, [10], undefined, 'own')).rejects.toThrow('ps did not start');
});

/** Limits off. The named program 11 ends, and before the second look its number goes to a stranger in the very same group, with a child. */
test('A STOP MUST STOP: a number given to a stranger before the second look claims neither the stranger nor its child', async () => {
  const group = 'tmux-spawn-a.scope';
  const w = world([inGroup(10, 1, group), inGroup(11, 10, group)], [11]);
  const named = await nameDoomed(w.host, [10], undefined, 'own');
  w.live.delete(10);
  w.live.set(11, { ...inGroup(11, 1, group), start: 999 });
  w.live.set(12, inGroup(12, 11, group));
  w.host.tree = async root =>
    ({ kind: 'read', rows: root === 11 ? [w.live.get(12)] : [] }) as unknown as Awaited<ReturnType<typeof w.host.tree>>;
  // The look is asked with what was named, as the stop asks it while the numbers are still believed.
  expect(await nameDoomed(w.host, named, undefined, 'own')).toEqual([]);
});

test('A STOP MUST STOP: the person’s own browser, opened by the ferret, keeps running with all it started, and is named in one line', async () => {
  const browser = 'app-browser-11.scope';
  // Its first helper was started before the browser took its own group, so it still stands in the ferret's.
  const w = world(
    [row(10, 1), inGroup(11, 10, browser), row(12, 11), inGroup(13, 11, browser), row(14)],
    [11, 12, 13, 14],
  );
  const left: number[] = [];
  await patient(w, await nameDoomed(w.host, [10], owned, 'own', pid => left.push(pid)));
  expect(w.signals.toSorted()).toEqual(['SIGTERM:10', 'SIGTERM:14']);
  expect([...w.live.keys()]).toEqual([11, 12, 13]);
  expect(left).toEqual([11]);
});

test('A STOP MUST STOP: a browser that takes its own group while the stop is on is left alone too', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const named = await nameDoomed(w.host, [10], owned, 'own');
  w.live.set(11, inGroup(11, 10, 'app-browser-11.scope'));
  await patient(w, named);
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('A STOP MUST STOP, LIMITS OFF: a pane inside a desktop terminal’s group is ended with all below it', async () => {
  const terminal = 'app-terminal-5.scope';
  const w = world([inGroup(10, 1, terminal), inGroup(11, 10, terminal)], [11]);
  await patient(w, await nameDoomed(w.host, [10], undefined, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
});

test('A STOP MUST STOP: a browser that a test or a tool drives takes the same group, and is ended with the ferret', async () => {
  for (const flag of [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-pipe',
    '--enable-automation',
  ]) {
    const driven = { ...inGroup(11, 10, 'app-browser-11.scope'), argv: `/usr/bin/browser ${flag} about:blank` };
    const w = world([row(10, 1), driven, row(12, 11)], [11, 12]);
    await patient(w, await nameDoomed(w.host, [10], owned, 'own'));
    expect(w.signals.toSorted()).toEqual(['SIGTERM:10', 'SIGTERM:11', 'SIGTERM:12']);
  }
});

test('A STOP MUST STOP: the look after the window closed does not find the helpers of the person’s browser in the ferret’s group', async () => {
  // xdg-open is gone, so no pane leads to the browser: only its helpers, in the ferret's group, are met.
  const w = world([row(10, 1), inGroup(11, 5, 'app-browser-11.scope'), row(12, 11), row(13, 12), row(77, 1)]);
  const left = new Set<number>();
  const name = async (roots: Parameters<typeof nameDoomed>[1]) =>
    await nameDoomed(w.host, roots, owned, 'own', pid => left.add(pid));
  await endDoomed(w.host, await name([10]), 'fy-own', async () => {}, { stepMs: 5, pollMs: 1 }, name);
  expect(w.signals.toSorted()).toEqual(['SIGTERM:10', 'SIGTERM:77']);
  expect([...w.live.keys()]).toEqual([11, 12, 13]);
  expect([...left]).toEqual([11]);
  // The same browser driven by a test: its helpers are the ferret's.
  const test = world([
    row(10, 1),
    { ...inGroup(11, 5, 'app-browser-11.scope'), argv: 'browser --headless' },
    row(12, 11),
  ]);
  test.protect([99, 5, 1]);
  await test.end(await nameDoomed(test.host, [10], owned, 'own'));
  expect(test.signals.toSorted()).toEqual(['SIGTERM:10', 'SIGTERM:12']);
});

test('A STOP MUST STOP: a browser whose command cannot be read is taken for the person’s', async () => {
  const w = world([row(10, 1), inGroup(11, 10, 'app-browser-11.scope')], [11]);
  w.host.commandOf = async () => await Promise.reject(new Error('EMFILE'));
  await patient(w, await nameDoomed(w.host, [10], owned, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('A STOP MUST STOP: the words of a driven browser count as whole words, and never make a stranger ours', async () => {
  const browser = 'app-browser-11.scope';
  for (const argv of [
    'browser https://example.invalid/?q=--headless',
    'browser --headless-looking',
    'browser x--enable-automation',
  ]) {
    const w = world([row(10, 1), { ...inGroup(11, 10, browser), argv }], [11]);
    await patient(w, await nameDoomed(w.host, [10], owned, 'own'));
    expect(w.signals).toEqual(['SIGTERM:10']);
  }
  // Started from the desktop with a debugging port: below no pane of ours and in no group of ours, so it is not even looked at.
  const w = world([
    row(10, 1),
    { ...inGroup(50, 5, 'app-browser-50.scope'), argv: 'browser --remote-debugging-port=9222' },
  ]);
  await patient(w, await nameDoomed(w.host, [10], owned, 'own'));
  expect(w.signals).toEqual(['SIGTERM:10']);
});

test('A STOP MUST STOP: a helper is looked at once more right before its signal: its browser took the desktop’s group meanwhile', async () => {
  const w = world([row(10, 1), row(11), row(12, 11)], [11, 12]);
  const named = await nameDoomed(w.host, [10], owned, 'own');
  w.live.set(11, inGroup(11, 10, 'app-browser-11.scope'));
  await patient(w, named);
  expect(w.signals).toEqual(['SIGTERM:10']);
  expect([...w.live.keys()]).toEqual([11, 12]);
});

test('A STOP MUST STOP: an agent below a terminal server that stands in a desktop terminal’s group is no program of the person’s', async () => {
  const terminal = 'app-terminal-5.scope';
  // The session is gone, so no pane names the agent: only the look into the ferret's own group does.
  for (const above of [
    // The daemon was started in the same terminal; or it was started anew elsewhere, and the server is still where it was.
    [inGroup(99, 5, terminal), inGroup(7, 5, terminal)],
    [inGroup(99, 5, 'daemon.service'), { ...inGroup(7, 5, terminal), argv: '/usr/bin/tmux -S /run/s new-session' }],
  ]) {
    const w = world([...above, row(77, 7), row(78, 77)]);
    w.protect([99, 5, 1]);
    await patient(w, await nameDoomed(w.host, [], owned, 'own'));
    expect(w.signals).toEqual(['SIGTERM:77', 'SIGTERM:78']);
  }
});

test('A STOP MUST STOP: a driven browser that takes the desktop’s group while the stop is on is ended there', async () => {
  const w = world([row(10, 1), row(11), row(12, 11)], [11, 12]);
  const named = await nameDoomed(w.host, [10], owned, 'own');
  w.live.set(11, { ...inGroup(11, 10, 'app-browser-11.scope'), argv: 'browser --remote-debugging-pipe' });
  await patient(w, named);
  expect(w.signals.toSorted()).toEqual(['SIGTERM:10', 'SIGTERM:11', 'SIGTERM:12']);
  expect(w.live.size).toBe(0);
});

test('A STOP MUST STOP: a pane whose programs cannot be read stops the stop; one that ended meanwhile does not', async () => {
  const w = world([row(10, 1)]);
  const unread = { kind: 'unavailable', reason: 'no free file handle' } as never;
  w.host.tree = async () => unread;
  await expect(nameDoomed(w.host, [10], owned, 'own')).rejects.toThrow('could not read what process 10 started');
  w.host.tree = async () => {
    w.live.delete(10);
    return unread;
  };
  expect(await nameDoomed(w.host, [10], owned, 'own')).toEqual([]);
});

test('A STOP MUST STOP: without a procfs, what stands below the pane is named and ended by number and start', async () => {
  const w = world([row(10, 1), row(11)], [11]);
  const host = { ...w.host, processOf: undefined } as unknown as PaneProcessHost;
  const named = await nameDoomed(host, [10], undefined, 'own');
  await endDoomed(host, named, 'fy-own', async () => {}, { stepMs: 0, pollMs: 1 });
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:11']);
});

test('A STOP MUST STOP: a refused signal is a program that still runs, one that is gone is not, and any other failure is said', async () => {
  const refusing = (code: string, gone: boolean) => {
    const w = world([row(10, 1)]);
    w.host.signal = pid => {
      if (gone) w.live.delete(pid);
      throw Object.assign(new Error(code), { code });
    };
    return w;
  };
  const ended = refusing('ESRCH', true);
  await ended.end(await ended.name());
  const kept = refusing('EPERM', false);
  await expect(kept.end(await kept.name())).rejects.toThrow('pid 10 still runs');
  const broken = refusing('EINVAL', false);
  await expect(broken.end(await broken.name())).rejects.toThrow('EINVAL');
});

test('A STOP MUST STOP: the same program named twice is one, and a number with another start is another program', () => {
  const first = { pid: 11, start: 1, root: 10 };
  expect(withoutTwins([first, { pid: 11, start: 1 }, { pid: 11, start: 2 }])).toEqual([first, { pid: 11, start: 2 }]);
});

test('A STOP MUST STOP: the whole stop sweeps the group recorded last, and names the person’s browser once', async () => {
  const w = world([row(10, 1), inGroup(11, 10, 'app-browser-11.scope'), row(77, 1)], [11]);
  const said: string[] = [];
  const stop = new SessionStop(
    {
      tmux: {
        execute: async (args: readonly string[]) => ({
          code: 0,
          stdout: args[0] === 'list-panes' ? '10\n' : '',
          stderr: '',
        }),
      },
      processes: w.host,
      log: { warn: (line: string) => said.push(line) },
      treeEnd: { stepMs: 0, pollMs: 1 },
    } as never,
    async () => ({ session: 'fy-own', pid: 10, dead: false }) as never,
  );
  await stop.recordScope('own', other);
  await stop.recordScopeIf('own', 'ferretry-agent-own-9.scope', 'ferretry-agent-own-8.scope');
  await stop.recordScopeIf('own', other, owned);
  await stop.stop('%1' as RunnerHandle, 'now', 'own');
  expect(w.signals).toEqual(['SIGTERM:10', 'SIGTERM:77']);
  expect(said).toEqual(["Left running below fy-own: pid 11 looks like a browser of your own, not the ferret's"]);
});
