import type { WordSpace } from '../../contract/index.ts';

/**
 * Where a ferret's words from its project are read: the project, and the repository of that project its folder belongs to (the path
 * relative to the project folder, `/`-separated; absent when the folder is no repository row of the project, or is the project folder
 * itself, which is read as the project).
 */
export interface ProjectPlace {
  readonly project: string;
  readonly repo?: string;
}

const SEPARATOR = '|';

/**
 * The namespaces of a project place, nearest first: the repository's own `UL.yaml` files, then the project folder's. Both say
 * "from the project". The id of a repository's namespace is the project and the repository's path, so two repositories of one project
 * never share a namespace.
 */
export function projectSpaces(place: ProjectPlace | undefined): WordSpace[] {
  if (place === undefined) return [];
  const repo: WordSpace[] =
    place.repo === undefined || place.repo === '.'
      ? []
      : [{ kind: 'project', id: `${place.project}${SEPARATOR}${place.repo}` }];
  return [...repo, { kind: 'project', id: place.project }];
}

/** The reverse of {@link projectSpaces} for one namespace id. */
export function projectPlaceOf(id: string): ProjectPlace {
  const at = id.indexOf(SEPARATOR);
  return at < 0 ? { project: id } : { project: id.slice(0, at), repo: id.slice(at + 1) };
}
