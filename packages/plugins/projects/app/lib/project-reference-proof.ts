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
 *   - TOLD ONLY WHEN AN ANSWER CHANGED. The store notifies on every read it makes (loading, then ready) and on every event;
 *     a reader that is told redraws every message it holds. So this keeps its own index and tells its listeners only when
 *     what a mark can say changed: a project's id, handle, aliases, name or archived state, or that one came or went. The
 *     same list read again is silence, and the old index object is kept.
 *   - A BURST OF EVENTS IS ONE READ: a save that touches many projects publishes one event each; they are gathered and the
 *     list is read once, after the burst goes quiet.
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

/** The part of a project a mark's answer is made of: anything else (its folder, its repositories) cannot change a link. */
const answerOf = (project: ProjectInfo): string =>
  JSON.stringify([
    project.id,
    project.handle ?? null,
    project.aliases ?? [],
    project.name,
    project.archivedAt !== undefined,
  ]);

const sameIndex = (left: Index, right: Index): boolean => {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const [key, project] of left) {
    const other = right.get(key);
    if (other === undefined || answerOf(project) !== answerOf(other)) return false;
  }
  return true;
};

/** How long a burst of project events is gathered before the list is read once. */
export const PROJECT_EVENT_QUIET_MS = 100;

export const projectReferenceProof = (
  store: ProjectsStore,
  client: ProjectsClient,
  daemon: string,
  quietMs: number = PROJECT_EVENT_QUIET_MS,
): ReferenceProof => {
  let index: Index = NO_INDEX;
  let seen: ProjectsSlice | undefined;
  /** Reads the store's list into the index; `true` only when an answer a mark can give is different now. */
  const sync = (): boolean => {
    const slice = store.getSnapshot();
    if (slice === seen) return false;
    seen = slice;
    const next = slice.projects === null ? NO_INDEX : indexOf(slice.projects);
    if (sameIndex(index, next)) return false;
    index = next;
    return true;
  };
  const listeners = new Set<() => void>();
  let stopStore: (() => void) | undefined;
  let watching = 0;
  let stops: readonly ((() => void) | undefined)[] = [];
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const projectOf = (key: string): ProjectInfo | undefined => {
    sync();
    return index.get(key.toLowerCase());
  };
  return {
    scope: 'machine',
    subscribe: listener => {
      listeners.add(listener);
      if (listeners.size === 1) {
        sync();
        stopStore = store.subscribe(() => {
          if (sync()) for (const each of [...listeners]) each();
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopStore?.();
          stopStore = undefined;
        }
      };
    },
    watch: () => {
      // One read per machine however many readers are mounted: the FIRST reader starts it (a list already read is read again, since
      // nothing listened while nobody was mounted), and the events that change a project re-read it for as long as anyone watches.
      watching += 1;
      if (watching === 1) {
        const refresh = (): void => {
          clearTimeout(quiet);
          quiet = setTimeout(() => void store.refresh().catch(() => undefined), quietMs);
        };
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
          clearTimeout(quiet);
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
