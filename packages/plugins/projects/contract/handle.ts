/**
 * A PROJECT'S HANDLE (`+ferretry`): the one short, lower-case word a project is pointed at by. A name is free text and can
 * repeat, so a handle is made once by {@link projectHandleOf}, made unique on the machine by {@link claimHandle}, and kept
 * by the daemon. The app never derives one and nobody types one in: it is read from the project list.
 *
 * A rename gives a new handle and the old ones stay as ALIASES, so an old message still links ({@link renameHandles}). A
 * handle or alias in use is never given to another project, a deleted one included (its tombstone keeps them).
 *
 * The grammar in `@ferretry/app` (`PROJECT_HANDLE_BODY`) spells the same bound: the app does not depend on a plugin.
 */

/** The longest handle. */
export const MAX_PROJECT_HANDLE = 64;
/** How many old handles a project keeps as aliases, newest first. */
export const MAX_PROJECT_ALIASES = 10;
/** The shape of every handle: a letter first, then letters, digits and single dashes, never ending on a dash. */
export const PROJECT_HANDLE_PATTERN = /^[a-z](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;

const NO_NAME_HANDLE = 'project';

/** A name as a handle: lower case, accents dropped, everything but a-z 0-9 one dash, trimmed, a letter first, at most 64. */
export function projectHandleOf(name: string): string {
  const spelled = name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  if (spelled === '') return NO_NAME_HANDLE;
  const lettered = /^[a-z]/u.test(spelled) ? spelled : `p-${spelled}`;
  return lettered.slice(0, MAX_PROJECT_HANDLE).replace(/-+$/u, '');
}

/** `base`, or `base-2`, `base-3` … the first one not in `taken`; the suffix always fits inside the bound. */
export function claimHandle(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let count = 2; ; count += 1) {
    const suffix = `-${count}`;
    const candidate = `${base.slice(0, MAX_PROJECT_HANDLE - suffix.length).replace(/-+$/u, '')}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** A project's handles: the current one and the old ones (newest first). */
export interface ProjectHandles {
  readonly handle: string;
  readonly aliases: string[];
}

/**
 * The handles after a project is named `name`. `taken` is every handle and alias on the machine, the project's own
 * included (a deleted project's too). The project's own current handle and aliases are free for it to take back; nobody
 * else's ever is.
 */
export function renameHandles(input: {
  readonly name: string;
  readonly handle: string;
  readonly aliases: readonly string[];
  readonly taken: ReadonlySet<string>;
}): ProjectHandles {
  const base = projectHandleOf(input.name);
  if (base === input.handle) return { handle: input.handle, aliases: [...input.aliases] };
  const own = new Set([input.handle, ...input.aliases]);
  const others = new Set([...input.taken].filter(each => !own.has(each)));
  const handle = claimHandle(base, others);
  if (handle === input.handle) return { handle: input.handle, aliases: [...input.aliases] };
  const aliases = [input.handle, ...input.aliases.filter(each => each !== handle && each !== input.handle)].slice(
    0,
    MAX_PROJECT_ALIASES,
  );
  return { handle, aliases };
}

/** Anything that can hold handles: a project or a deleted project's tombstone. */
interface HandleHolder {
  readonly handle?: string | undefined;
  readonly aliases?: readonly string[] | undefined;
}

/** What `withHandles` needs of the registry file. */
interface HandleFile {
  readonly projects: readonly (HandleHolder & { readonly name: string })[];
  readonly tombstones?: readonly HandleHolder[] | undefined;
}

/** Every handle and alias in use on the machine: the live projects' and, while the tombstone is kept, the deleted ones'. */
export function takenHandles(file: HandleFile): Set<string> {
  const taken = new Set<string>();
  for (const holder of [...file.projects, ...(file.tombstones ?? [])]) {
    if (holder.handle !== undefined) taken.add(holder.handle);
    for (const alias of holder.aliases ?? []) taken.add(alias);
  }
  return taken;
}

/**
 * The file with a handle on every project, made in list order (oldest first) for the ones that have none: a record written
 * before handles is given one at the next read or write, and that is all the migration there is. The very same object when
 * nothing is missing, so a caller can tell "nothing to write" by identity.
 */
export function withHandles<File extends HandleFile>(file: File): File {
  if (file.projects.every(project => project.handle !== undefined)) return file;
  const taken = takenHandles(file);
  const projects = file.projects.map(project => {
    if (project.handle !== undefined) return project;
    const handle = claimHandle(projectHandleOf(project.name), taken);
    taken.add(handle);
    return { ...project, handle };
  });
  return { ...file, projects };
}
