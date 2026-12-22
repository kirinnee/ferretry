import type { PluginCommandContext } from '@ferretry/app';
import type { CommandBarEntry, CommandBarSource } from '@ferretry/app/ui';
import { projectsStoreFor } from '../views/context.ts';
import { projectPath } from './paths.ts';

/**
 * `+` IN THE COMMAND BAR: typing `+` narrows the bar to this machine's projects, by the same handle a message points at them
 * with (`+ferretry`). It lists nothing for any other text, so the bar's places and searches are not crowded by it.
 *
 * It reads the machine's one project list (`projectsStoreFor`), starts the read the first time a `+` is typed and asks the bar to
 * list again when it lands. An archived project is listed faded, never hidden: it still links, and "did we have a project
 * called that?" is the question the bar is asked. A project with no handle (an older record not yet given one) is left out: it
 * cannot be pointed at.
 */
export const projectMarkSource = (context: PluginCommandContext): CommandBarSource => {
  const store = projectsStoreFor(context.client);
  let started = false;
  return {
    list: query => {
      if (!query.startsWith('+')) return [];
      if (!started) {
        started = true;
        void store
          .hydrate()
          .then(() => context.changed())
          .catch(() => undefined);
      }
      const needle = query.slice(1).trim().toLowerCase();
      return store.projects().flatMap((project): CommandBarEntry[] => {
        const { handle } = project;
        if (handle === undefined) return [];
        const aliases = project.aliases ?? [];
        const haystack = [handle, ...aliases, project.name.toLowerCase(), project.path.toLowerCase()];
        if (needle !== '' && !haystack.some(word => word.includes(needle))) return [];
        return [
          {
            id: `project-mark-${project.id}`,
            group: 'Projects',
            label: `+${handle}`,
            description: project.name,
            detail: project.path,
            // The bar ranks what a source gives it against the WHOLE query, `+` included, so the other words wear the sigil too.
            keywords: [`+${project.name.toLowerCase()}`, ...aliases.map(alias => `+${alias}`)],
            ...(project.archivedAt === undefined ? {} : { muted: true }),
            run: () => context.navigate(projectPath(context.daemon, project.id)),
          },
        ];
      });
    },
  };
};
