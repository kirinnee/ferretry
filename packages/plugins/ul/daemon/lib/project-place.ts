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

/** What stands before the key of a part in the id of a part's namespace (a control character: no project, path or key holds one). */
const PART = '\u0001';

/**
 * The namespaces of the PARTS of a project (`parts:` of its `UL.yaml`), for the part keys a text belongs to, nearest first: for each part,
 * the repository's own file and then the project folder's, as the words of the whole project are. The id is the one of
 * {@link projectSpaces} and the part's key.
 */
export function partSpaces(place: ProjectPlace | undefined, keys: readonly string[]): WordSpace[] {
  return keys.flatMap(key => projectSpaces(place).map(space => ({ ...space, id: `${space.id}${PART}${key}` })));
}

/** The reverse of {@link projectSpaces} and {@link partSpaces} for one namespace id. */
export function projectPlaceOf(id: string): ProjectPlace & { readonly part?: string } {
  const cut = id.indexOf(PART);
  const part = cut < 0 ? undefined : id.slice(cut + PART.length);
  const place = cut < 0 ? id : id.slice(0, cut);
  const at = place.indexOf(SEPARATOR);
  return {
    ...(at < 0 ? { project: place } : { project: place.slice(0, at), repo: place.slice(at + 1) }),
    ...(part === undefined ? {} : { part }),
  };
}
