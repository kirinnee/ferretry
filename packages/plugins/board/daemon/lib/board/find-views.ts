/**
 * The views of a page of tasks: what a Find answers. A task's view needs its neighbourhood (ancestors, live
 * descendants, dependencies, dependents) and Asks' open asks, so a page of 25 reads 25 neighbourhoods (a few indexed
 * reads each, five at a time) and ONE derivation over their union, never the whole board.
 */
import type { Task, TaskId, TaskView } from '../../../contract/index.ts';
import { deriveView, gatherDerivation, neighbourhoodOf } from './derive.ts';
import { BoardIndex, type LaneSets } from './graph.ts';
import type { BoardStore } from './ports.ts';
import { historyCursor } from './working-index.ts';

type FindViewPorts = Parameters<typeof gatherDerivation>[3] & {
  readonly store: Pick<BoardStore, 'neighbourhood'>;
  readonly machineId: () => string | undefined;
};

/** Neighbourhoods read at once: a page is never more than 50 tasks, and the worker is one thread. */
const AT_ONCE = 5;

/** The newest events a listed task carries beside its structural ones (the store's default window). */
const LISTED_TAIL = 5;

export class FindViews {
  constructor(
    private readonly ports: FindViewPorts,
    private readonly laneSetsOf: (projects: readonly Task['projectId'][]) => Promise<LaneSets>,
  ) {}

  /** The views of `tasks`, in their order, with every board's lanes (read once for the projects they name). */
  async viewsOf(tasks: readonly Task[]): Promise<{ readonly views: readonly TaskView[]; readonly laneSets: LaneSets }> {
    if (tasks.length === 0) return { views: [], laneSets: new Map() };
    const around = new Map<TaskId, Task>();
    for (let at = 0; at < tasks.length; at += AT_ONCE) {
      const found = await Promise.all(
        tasks.slice(at, at + AT_ONCE).map(async task => await this.ports.store.neighbourhood(task.id)),
      );
      for (const task of found.flat()) if (!around.has(task.id)) around.set(task.id, task);
    }
    // The page's own copy of each task wins: it is the one whose window the page chose.
    for (const task of tasks) around.set(task.id, task);
    const everyone = [...around.values()];
    const laneSets = await this.laneSetsOf(everyone.map(task => task.projectId));
    const index = new BoardIndex(everyone, this.ports.machineId() ?? '');
    const needed = new Map<TaskId, Task>();
    for (const task of tasks) for (const near of neighbourhoodOf(task, index)) needed.set(near.id, near);
    const derivation = await gatherDerivation([...needed.values()], index, laneSets, this.ports);
    return {
      views: tasks.map(task => ({ ...deriveView(task, derivation), ...historyCursor(task, LISTED_TAIL) })),
      laneSets,
    };
  }
}
