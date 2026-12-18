/** Pinned projects become phone shortcuts, over the same registry and device pins as the switch sheet. */
import type { NavShortcut, NavShortcutsSource } from '@ferretry/app';
import { ProjectChanged, ProjectRegistered, ProjectRemoved } from '../../../contract/index.ts';
import type { ProjectsClient } from '../../lib/client.ts';
import type { ProjectsStore } from '../../lib/projects-store.ts';
import { projectPath } from '../../lib/paths.ts';
import { isArchived } from '../archive/archive-model.ts';
import { devicePins, type PinsStore } from './pins-store.ts';
import { pinKey } from './switch-model.ts';

export function projectNavShortcuts(
  projects: ProjectsStore,
  daemon: string,
  client: Pick<ProjectsClient, 'subscribe'>,
  pins: PinsStore = devicePins,
): NavShortcutsSource {
  let held: readonly NavShortcut[] = [];
  const snapshot = (): readonly NavShortcut[] => {
    const byKey = new Map(
      projects
        .projects()
        .filter(project => !isArchived(project))
        .map(project => [pinKey(daemon, project.id), project]),
    );
    const next = pins.snapshot().flatMap(key => {
      const project = byKey.get(key);
      return project === undefined
        ? []
        : [{ key, icon: 'folder', label: project.name, to: projectPath(daemon, project.id) }];
    });
    if (JSON.stringify(held) !== JSON.stringify(next)) held = next;
    return held;
  };
  return {
    snapshot,
    subscribe: changed => {
      const offPins = pins.subscribe(changed);
      const offProjects = projects.subscribe(changed);
      // The shell's background client has its own registry store. Foreground writes cannot refresh it, so listen
      // through that same client and re-read after each registry event, even when an older read is still in flight.
      const refresh = (): void => void projects.refresh().catch(() => {});
      const offEvents = [ProjectRegistered, ProjectChanged, ProjectRemoved].map(event =>
        client.subscribe?.(event, refresh),
      );
      void projects.hydrate().catch(() => {});
      return () => {
        offPins();
        offProjects();
        for (const off of offEvents) off?.();
      };
    },
  };
}
