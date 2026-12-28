/** What several of the board's surfaces read about this machine: its name on this device, its ferrets and its projects. */
import { daemonOfClient, daemonTitle, usePairedDaemons } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BoardMachine } from '../hooks/use-board.ts';
import { THIS_MACHINE } from '../lib/machine.ts';
import type { BoardRuntime, FerretRow } from './runtime.ts';

export const MACHINE = { connection: THIS_MACHINE, name: 'This machine' } as const;

/** The one machine of this half under the name this device calls it by: a line about its age or its silence names it. */
export const useNamedMachines = (client: PluginClient): readonly BoardMachine[] => {
  const daemon = daemonOfClient(client);
  const paired = usePairedDaemons().find(entry => entry.daemon === daemon);
  const name = paired === undefined ? MACHINE.name : daemonTitle(paired);
  return useMemo(() => [{ connection: THIS_MACHINE, name }], [name]);
};

/** The ferrets' callsigns by id, read once from the daemon. */
export const useFerrets = (runtime: BoardRuntime): readonly FerretRow[] => {
  const [rows, setRows] = useState<readonly FerretRow[]>([]);
  useEffect(() => {
    let live = true;
    void runtime.ferrets().then(found => {
      if (live) setRows(found);
    });
    return () => {
      live = false;
    };
  }, [runtime]);
  return rows;
};

export const useCallsigns = (rows: readonly FerretRow[]): ReadonlyMap<string, string> =>
  useMemo(() => new Map(rows.map(row => [row.id, row.name] as const)), [rows]);

/** The project names for the task page's byline. */
export const useProjectNames = (runtime: BoardRuntime): ((id: string) => string) => {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    const release = runtime.store.watchProjects(THIS_MACHINE);
    const read = (): void => {
      const projects = runtime.store.projectsState(THIS_MACHINE.daemonId).projects ?? [];
      setNames(new Map(projects.map(project => [project.id, project.name] as const)));
    };
    read();
    const stop = runtime.store.subscribe(read);
    return () => {
      stop();
      release();
    };
  }, [runtime]);
  return useCallback((id: string) => names.get(id) ?? id.slice(0, 8), [names]);
};
