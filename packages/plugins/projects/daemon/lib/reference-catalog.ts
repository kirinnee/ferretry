import {
  type ReferenceCatalogEntry,
  type ReferenceCatalogProvider,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';
import type { ProjectInfo } from '../../contract/index.ts';

/** The catalog's own bounds for the printed label and detail; a longer one is cut, never refused. */
const MAX_LABEL = 256;
const MAX_DETAIL = 512;
/** The entry schema allows four aliases a row is found by: the newest four a project kept. */
const MAX_ALIASES = 4;

const touchedMs = (project: ProjectInfo): number => {
  const parsed = Date.parse(project.lastActivity ?? project.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * THE `+` MENU OF A FERRET'S COMPOSER (reference.catalog, key `+`): the machine's projects, newest first (by its last activity
 * when a record has one, else by when it was made). The
 * token is the project's handle, the label its name and the detail its folder; the old handles it kept are other words it
 * is found by. An ARCHIVED project is `closed`: known (so `+handle` still proves and links) but not offered until its handle
 * is typed exactly. A project with no handle is left out: it cannot be written.
 *
 * Nothing here is asked of the operator beyond what `GET /v1/projects` already asks (names and folders; no pane, page or
 * vault text), so the provider declares no `demand`: a caller that may not read the list gets the list route's refusal,
 * and learns nothing from this one either.
 */
export const projectEntries = (projects: readonly ProjectInfo[]): readonly ReferenceCatalogEntry[] =>
  projects
    .flatMap(project => (project.handle === undefined ? [] : [{ project, handle: project.handle }]))
    .sort(
      (left, right) =>
        Number(left.project.archivedAt !== undefined) - Number(right.project.archivedAt !== undefined) ||
        touchedMs(right.project) - touchedMs(left.project) ||
        left.handle.localeCompare(right.handle),
    )
    .slice(0, referenceCatalogLimit('+'))
    .map(({ project, handle }) => ({
      token: handle,
      label: project.name.slice(0, MAX_LABEL),
      detail: project.path.slice(0, MAX_DETAIL),
      ...(project.aliases === undefined || project.aliases.length === 0
        ? {}
        : { aliases: project.aliases.slice(0, MAX_ALIASES) }),
      ...(project.archivedAt === undefined ? {} : { closed: true }),
    }));

export const projectReferenceProvider = (list: () => Promise<readonly ProjectInfo[]>): ReferenceCatalogProvider => ({
  entries: async () => projectEntries(await list()),
});
