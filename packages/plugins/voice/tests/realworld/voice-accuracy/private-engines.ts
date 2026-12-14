/**
 * Every harness invocation runs on PRIVATE engine folders. `install()` rewrites a folder to this commit's pins and deletes native
 * files that will not start, so the shared benchmark cache (/tmp/claude-1000/vc-native-bench) must never be handed to it.
 * No path given: a fresh mkdtemp folder (the engine is fetched again). A path given: used as is, unless its CANONICAL destination
 * is the shared cache or inside it. The check runs before anything is created or installed, on every engine folder, allocated
 * ones included, and it holds for a folder that does not exist yet (nearest existing parent, symlinks resolved, plus the rest)
 * and for a symlink, dangling or not, that points into the cache.
 */
import { lstatSync, mkdtempSync, readlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const SHARED_ENGINE_CACHE = '/tmp/claude-1000/vc-native-bench';

const MAX_LINKS = 40;

/** Where `path` really is, or would be: the nearest existing parent made real, then the components that do not exist yet. */
export function canonicalDestination(path: string, links = 0): string {
  const absolute = isAbsolute(path) ? path : join(process.cwd(), path);
  const rest: string[] = [];
  let head = absolute;
  for (;;) {
    try {
      return resolve(realpathSync(head), ...rest.reverse());
    } catch {
      // not a real path yet: a dangling symlink still names a destination, anything else is a component to create
      let isLink = false;
      try {
        isLink = lstatSync(head).isSymbolicLink();
      } catch {
        isLink = false;
      }
      if (isLink) {
        if (links >= MAX_LINKS) throw new Error(`${path} is a symlink loop`);
        const target = resolve(dirname(head), readlinkSync(head));
        return canonicalDestination(resolve(target, ...rest.reverse()), links + 1);
      }
      const parent = dirname(head);
      if (parent === head) return resolve(absolute);
      rest.push(head.slice(parent.length === 1 ? 1 : parent.length + 1));
      head = parent;
    }
  }
}

/** Throws when the canonical destination of `path` is the shared engine cache or anything under it. */
export function refuseSharedCache(path: string): string {
  const rel = relative(canonicalDestination(SHARED_ENGINE_CACHE), canonicalDestination(path));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)))
    throw new Error(`${path} is under ${SHARED_ENGINE_CACHE}, the shared engine cache; use a private folder`);
  return path;
}

/** Fresh private folder: the temp root is checked first, so nothing is created under the cache, and the result again. */
const freshFolder = (name: string): string =>
  refuseSharedCache(mkdtempSync(join(refuseSharedCache(tmpdir()), `voiceacc-${name}-`)));

/** Sets FY_VOICE_ENGINE_DIR and FY_REPLY_VOICE_DIR to private folders (given ones are checked, missing ones are allocated). */
export function allocatePrivateEngineDirs(env: Record<string, string | undefined> = process.env): void {
  const names = ['FY_VOICE_ENGINE_DIR', 'FY_REPLY_VOICE_DIR'] as const;
  for (const name of names) {
    const given = env[name];
    if (given !== undefined && given !== '') refuseSharedCache(given); // every given folder is checked before any is created
  }
  for (const name of names) {
    const given = env[name];
    if (given === undefined || given === '') env[name] = freshFolder(name);
  }
}
