import { expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { fenced } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import type { HeldPipe } from '../../../contract/held-pipes.ts';
import { heldEnv, heldWorld } from '../../integration/daemon/support/held-fixture.ts';
import { BunTmuxProcess } from '../../integration/daemon/support/host-spawn.ts';

/**
 * What RESTING held ferrets cost: N holders (each a shell, its one watcher and the watcher's sleep) beside their agents, measured as the
 * proportional set size (PSS, never RSS) and the processor time of everything under each pane, over a window. The numbers print; the
 * only assertions are that every holder is still there and that a ferret costs two extra processes. Defaults are small enough for
 * a normal run; `FY_HELD_RESTING=100` and `FY_HELD_RESTING_SECONDS=300` make the measured run.
 */
const FERRETS = Number(process.env.FY_HELD_RESTING ?? 10);
const SECONDS = Number(process.env.FY_HELD_RESTING_SECONDS ?? 10);
const TICKS = 100;

async function tree(root: number): Promise<number[]> {
  const found = [root];
  for (let index = 0; index < found.length; index += 1) {
    const pid = found[index] as number;
    const tasks = await readdir(`/proc/${pid}/task`).catch(() => []);
    for (const task of tasks) {
      const children = (await readFile(`/proc/${pid}/task/${task}/children`, 'utf8').catch(() => '')).trim();
      for (const child of children.split(' ').filter(Boolean)) found.push(Number(child));
    }
  }
  return found;
}
async function pss(pid: number): Promise<number> {
  const text = await readFile(`/proc/${pid}/smaps_rollup`, 'utf8').catch(() => '');
  return Number(/^Pss:\s+(\d+) kB/mu.exec(text)?.[1] ?? 0);
}
async function cpu(pid: number): Promise<number> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[11] ?? 0) + Number(fields[12] ?? 0) + Number(fields[13] ?? 0) + Number(fields[14] ?? 0);
}

test(`resting held ferrets: ${FERRETS} holders for ${SECONDS} s`, async () => {
  const w = await heldWorld({ watcherEveryMs: 60_000 });
  const handles: HeldPipe[] = [];
  try {
    for (let n = 0; n < FERRETS; n += 1) {
      const ferret = `rest${n}` as FerretId;
      const result = await w.pipes.launch({
        ferret,
        cwd: fenced(w.root),
        command: [process.execPath, '-e', 'setInterval(() => undefined, 1000)'],
        env: heldEnv(),
      });
      if (!result.ok) throw new Error(`${ferret}: ${result.error}`);
      await result.value.detach();
      handles.push(result.value);
    }
    const tmux = new BunTmuxProcess('tmux', w.socket);
    const panes = (await tmux.execute(['list-panes', '-a', '-F', '#{pane_pid}'])).stdout
      .split('\n')
      .filter(Boolean)
      .map(Number);
    expect(panes).toHaveLength(FERRETS);
    const holders = new Map<number, number[]>();
    for (const pane of panes) holders.set(pane, await tree(pane));
    const sum = async (select: (pids: number[]) => number[], read: (pid: number) => Promise<number>) => {
      let total = 0;
      for (const pids of holders.values()) for (const pid of select(pids)) total += await read(pid);
      return total;
    };
    const everyone = (pids: number[]) => pids;
    // Holder = the pane shell, its watcher and its watcher's sleep: everything under the pane except the agent subtree.
    const agents = new Set<number>(handles.map(handle => handle.pid));
    const holderOnly = (pids: number[]) => pids.filter(pid => !agents.has(pid) && !agents.has(Number(pid)));
    const before = await sum(everyone, cpu);
    await Bun.sleep(SECONDS * 1_000);
    const after = await sum(everyone, cpu);
    const rest = new Map<number, number[]>();
    for (const pane of panes) rest.set(pane, await tree(pane));
    const processes = [...rest.values()].reduce((count, pids) => count + pids.length, 0);
    const holderPss = await sum(holderOnly, pss);
    const agentPss = await sum(pids => pids.filter(pid => agents.has(pid)), pss);
    const ticks = after - before;
    console.log(
      `held-pipes resting: ferrets=${FERRETS} seconds=${SECONDS} holder-pss-kb=${holderPss} (per ferret ${(holderPss / FERRETS).toFixed(0)}) ` +
        `agent-pss-kb=${agentPss} processes-per-ferret=${(processes / FERRETS).toFixed(1)} ` +
        `cpu-ticks=${ticks} (${((ticks / TICKS / SECONDS) * 100).toFixed(2)} % of one core for all holders and agents)`,
    );
    expect(processes / FERRETS).toBeLessThanOrEqual(4);
  } finally {
    for (const handle of handles) await handle.stop();
    await w.cleanup();
  }
}, 900_000);
