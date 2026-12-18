/** Pinned projects become phone shortcuts, over the same registry and device pins as the switch sheet. */
import type { NavShortcut, NavShortcutsSource } from '@ferretry/app';
import type { ProjectsStore } from '../../lib/projects-store.ts';
import { projectPath } from '../../lib/paths.ts';
import { isArchived } from '../archive/archive-model.ts';
import { devicePins, type PinsStore } from './pins-store.ts';
import { pinKey } from './switch-model.ts';

export function projectNavShortcuts(
  projects: ProjectsStore,
  daemon: string,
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
      return project === undefined ? [] : [{ key, label: project.name, to: projectPath(daemon, project.id) }];
    });
    if (JSON.stringify(held) !== JSON.stringify(next)) held = next;
    return held;
  };
  return {
    snapshot,
    subscribe: changed => {
      const offPins = pins.subscribe(changed);
      const offProjects = projects.subscribe(changed);
      void projects.hydrate().catch(() => {});
      return () => {
        offPins();
        offProjects();
      };
    },
  };
}
