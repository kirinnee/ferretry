import type { ConfigAskTitle } from '@ferretry/kernel/contract';
import { type ProjectInfo, ProjectIdSchema } from '../../contract/index.ts';
import type { ProjectRegistry } from '../lib/registry.ts';

/** The project as a person knows it: its name and the handle a message points at it by. Never its number. */
export const projectTitle = (project: Pick<ProjectInfo, 'name' | 'handle'>): string =>
  project.handle === undefined ? project.name : `${project.name} (+${project.handle})`;

/** What a settings ask calls a project's settings file (`config.ask-title`): a project nobody knows has no title, and so cannot be asked about. */
export const askTitle = (registry: Pick<ProjectRegistry, 'find'>): ConfigAskTitle => ({
  read: async item => {
    const id = ProjectIdSchema.safeParse(item);
    const project = id.success ? await registry.find(id.data) : undefined;
    return project === undefined ? undefined : projectTitle(project);
  },
});
