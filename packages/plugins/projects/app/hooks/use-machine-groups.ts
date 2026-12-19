/**
 * THE PROJECTS LIST ACROSS EVERY PAIRED MACHINE: one row per project, however many machines hold it.
 *
 * The app already holds a client for every machine where Projects runs (`useEveryDaemon`); each one is read through the
 * SAME per-client store a machine's own page uses, so a machine is read once and its answer is kept when it goes
 * quiet. Nothing is sent from one machine to another. The page's own machine reads through the store the page already
 * holds, which also covers the places that have no shell rows (a suite, a harness frame): it is always in the list.
 */
import { type DaemonReach, useEveryDaemon } from '@ferretry/app';
import { useEffect, useMemo, useReducer } from 'react';
import { groupProjects, type MachineProjects, type ProjectGroup } from '../lib/machine-groups.ts';
import type { ProjectsStore } from '../lib/projects-store.ts';
import { projectsStoreFor } from '../views/context.ts';

interface Source {
  readonly daemon: string;
  readonly machine: string;
  readonly online: boolean;
  readonly store: ProjectsStore;
}

/** The machines to read: every shell row, with the page's own machine on the store the page holds. */
export const sourcesOf = (rows: readonly DaemonReach[], here: string, hereStore: ProjectsStore): readonly Source[] => {
  const others = rows
    .filter(row => row.daemon !== here)
    .map(row => ({
      daemon: row.daemon,
      machine: row.machine,
      online: row.online,
      store: projectsStoreFor(row.client),
    }));
  const own = rows.find(row => row.daemon === here);
  return [{ daemon: here, machine: own?.machine ?? here, online: own?.online ?? true, store: hereStore }, ...others];
};

/** What each machine last said, from `sources`: the same facts the model groups. */
export const machinesOf = (sources: readonly Source[]): readonly MachineProjects[] =>
  sources.map(source => {
    const slice = source.store.getSnapshot();
    return {
      daemon: source.daemon,
      machine: source.machine,
      // Online and the last read not failed: a machine whose read failed is not shown as answering.
      reachable: source.online && slice.status !== 'error',
      projects: slice.projects,
      readAt: slice.readAt,
    };
  });

/** The rows of the list, read from machine `here`, live as any machine's answer changes. */
export const useMachineGroups = (here: string, hereStore: ProjectsStore): readonly ProjectGroup[] => {
  const rows = useEveryDaemon();
  const sources = useMemo(() => sourcesOf(rows, here, hereStore), [rows, here, hereStore]);
  const [tick, bump] = useReducer((count: number) => count + 1, 0);

  // Every OTHER machine is read once it is up (the page reads its own); one that comes back is read again. A failed read is the store's status.
  const upKey = sources.map(source => `${source.daemon}:${source.online}`).join('|');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `upKey` names the facts the reads depend on; `sources` changes identity with every unrelated row update
  useEffect(() => {
    for (const source of sources)
      if (source.online && source.daemon !== here) void source.store.hydrate().catch(() => {});
  }, [upKey]);

  useEffect(() => {
    const stops = sources.map(source => source.store.subscribe(bump));
    return () => {
      for (const stop of stops) stop();
    };
  }, [sources]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `tick` is the store changes the memo must follow; a slice is read inside `machinesOf`
  return useMemo(() => groupProjects(machinesOf(sources), here), [sources, here, tick]);
};
