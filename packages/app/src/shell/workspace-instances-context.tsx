import type { PanelInstance, PanelInstanceActions, PanelInstanceStatus } from '@ferretry/kernel/manifest';
import { createContext, type ReactNode, useContext, useEffect, useRef } from 'react';
import type { InstanceActions, WorkspaceInstances } from './workspace-instances.ts';

const Instances = createContext<WorkspaceInstances | null>(null);
export const WorkspaceInstancesProvider = ({
  store,
  children,
}: {
  readonly store: WorkspaceInstances;
  readonly children: ReactNode;
}) => <Instances.Provider value={store}>{children}</Instances.Provider>;
export const useWorkspaceInstances = (): WorkspaceInstances | null => useContext(Instances);

/** A panel publishes its existing list; no second polling or transport in the shell. */
export function useWorkspaceInstanceList(
  panel: string,
  items: readonly PanelInstance[],
  actions: PanelInstanceActions,
  ready = true,
): WorkspaceInstances | null {
  const store = useWorkspaceInstances();
  const latest = useRef(actions);
  latest.current = actions;
  const previous = useRef<readonly string[]>(
    store
      ?.list()
      .filter(tab => tab.key.startsWith(`${panel}:`))
      .map(tab => tab.key) ?? [],
  );
  const first = useRef(true);
  const identity = JSON.stringify(items);
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity is the complete list value
  useEffect(() => {
    if (store === null || !ready) return;
    const keys = items.map(item => `${panel}:${item.id}`);
    for (const key of previous.current) if (!keys.includes(key)) store.remove(key);
    for (const item of items) {
      const callbacks: InstanceActions = {
        select: () => latest.current.select(item.id),
        close: options => latest.current.close(item.id, options),
      };
      store.open(
        {
          key: `${panel}:${item.id}`,
          panel,
          label: item.label,
          ...(item.opener === undefined ? {} : { opener: item.opener }),
          state: item.state ?? 'running',
          inUse: item.inUse ?? false,
          ...(item.status === undefined ? {} : { status: item.status }),
          ...(item.glyph === undefined ? {} : { glyph: item.glyph }),
          ...(item.favicon === undefined ? {} : { favicon: item.favicon }),
          ...(item.iconNote === undefined ? {} : { iconNote: item.iconNote }),
        },
        callbacks,
      );
    }
    const added = keys.filter(key => !previous.current.includes(key));
    if (added.length > 0 && store.active() === panel) store.select(added.at(-1) ?? panel);
    // A breakpoint remounts the panel; restore the instance this workspace still shows.
    else if (first.current && keys.includes(store.active())) store.select(store.active());
    previous.current = keys;
    first.current = false;
  }, [store, panel, identity, ready]);
  return store;
}

/**
 * Marks ONE tab of the ferret's page from outside its panel, for something the person must not miss while the tab is shut (a file that cannot
 * be read). A mark opens the tab beside the others, without going to it; with `undefined` the mark goes and the tab stays.
 */
export function useWorkspaceTabMark(panel: string, label: string, status: PanelInstanceStatus | undefined): void {
  const store = useWorkspaceInstances();
  useEffect(() => {
    if (store === null) return;
    if (status !== undefined) {
      store.open({ key: panel, panel, label, status });
      return;
    }
    const marked = store.list().find(tab => tab.key === panel && tab.status !== undefined);
    if (marked === undefined) return;
    const { status: _gone, ...tab } = marked;
    store.open(tab);
  }, [store, panel, label, status]);
}
