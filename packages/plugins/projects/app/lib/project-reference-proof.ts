import type { ReferenceProof, ReferenceProofAnswer } from '@ferretry/app';
import { type ProjectInfo, ProjectChanged, ProjectRegistered, ProjectRemoved } from '../../contract/index.ts';
import { projectPath } from './paths.ts';
import type { ProjectsClient } from './client.ts';
import type { ProjectsSlice, ProjectsStore } from './projects-store.ts';

/**
 * `conversation.reference-proof.project` (Conversation's hook family, shape in `@ferretry/app`): what proves a `+handle`.
 *
 *   - ONE READ PER MACHINE. The proof reads the machine's one `ProjectsStore` (the list every Projects screen shares), so a
 *     hundred `+handle` tokens on screen are one request, never one each. The shell builds this per daemon over that
 *     daemon's client, so it answers for the machine it was read from and no other.
 *   - THE KEY AS TYPED, THE CANONICAL ONE BACK. A handle or an old alias, in any case, proves to the project's CURRENT handle.
 *   - ARCHIVED LINKS AND SAYS SO. A deleted project is not in the list, so it is not proved: plain text.
 *   - A caller that may not read the projects gets a refused list, so nothing is proved and nothing is learned: the same
 *     demand as the list route, because it IS the list route.
 *   - The address is built from the project's id; a name never goes into it.
 */
type Index = ReadonlyMap<string, ProjectInfo>;

const NO_INDEX: Index = new Map();

/** Every handle and alias of every project, first holder wins (a handle is never given twice, so a clash is a bad file). */
const indexOf = (projects: readonly ProjectInfo[]): Index => {
  const index = new Map<string, ProjectInfo>();
  for (const project of projects) {
    if (project.handle !== undefined && !index.has(project.handle)) index.set(project.handle, project);
  }
  // Aliases after every current handle: a current handle is never shadowed by someone's old alias.
  for (const project of projects)
    for (const alias of project.aliases ?? []) if (!index.has(alias)) index.set(alias, project);
  return index;
};

export const projectReferenceProof = (store: ProjectsStore, client: ProjectsClient, daemon: string): ReferenceProof => {
  let indexed: { readonly slice: ProjectsSlice; readonly index: Index } | undefined;
  const indexNow = (): Index => {
    const slice = store.getSnapshot();
    if (slice.projects === null) return NO_INDEX;
    if (indexed?.slice !== slice) indexed = { slice, index: indexOf(slice.projects) };
    return indexed.index;
  };
  let watching = 0;
  let stops: readonly ((() => void) | undefined)[] = [];
  const projectOf = (key: string): ProjectInfo | undefined => indexNow().get(key.toLowerCase());
  return {
    scope: 'machine',
    subscribe: listener => store.subscribe(listener),
    watch: () => {
      // One read per machine however many readers are mounted: the FIRST reader starts it (a list already read is read again, since
      // nothing listened while nobody was mounted), and the events that change a project re-read it for as long as anyone watches.
      watching += 1;
      if (watching === 1) {
        const refresh = (): void => void store.refresh().catch(() => undefined);
        stops = [ProjectRegistered, ProjectChanged, ProjectRemoved].map(event => client.subscribe?.(event, refresh));
        void (store.known() ? store.refresh() : store.hydrate()).catch(() => undefined);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        watching -= 1;
        if (watching === 0) {
          for (const stop of stops) stop?.();
          stops = [];
        }
      };
    },
    prove: (key): ReferenceProofAnswer | undefined => {
      const project = projectOf(key);
      if (project?.handle === undefined) return undefined;
      return {
        key: project.handle,
        title: project.name,
        state: project.archivedAt === undefined ? 'open' : 'archived',
      };
    },
    href: key => {
      const project = projectOf(key);
      return project === undefined ? undefined : projectPath(daemon, project.id);
    },
  };
};
