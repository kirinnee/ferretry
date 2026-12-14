/**
 * Every harness invocation runs on PRIVATE engine folders. `install()` rewrites a folder to this commit's pins and deletes native
 * files that will not start, so the shared benchmark cache (/tmp/claude-1000/vc-native-bench) must never be handed to it.
 * No path given: a fresh mkdtemp folder (the engine is fetched again). A path given: used as is, unless it is under the shared
 * cache, which throws. `run.sh` passes its own persistent private folders.
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const SHARED_ENGINE_CACHE = '/tmp/claude-1000/vc-native-bench';

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** Throws when `path` is the shared engine cache or anything under it (a symlink into it included). */
export function refuseSharedCache(path: string): string {
  const rel = relative(real(SHARED_ENGINE_CACHE), real(path));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)))
    throw new Error(`${path} is under ${SHARED_ENGINE_CACHE}, the shared engine cache; use a private folder`);
  return path;
}

/** Sets FY_VOICE_ENGINE_DIR and FY_REPLY_VOICE_DIR to private folders (given ones are checked, missing ones are allocated). */
export function allocatePrivateEngineDirs(env: Record<string, string | undefined> = process.env): void {
  for (const name of ['FY_VOICE_ENGINE_DIR', 'FY_REPLY_VOICE_DIR'] as const) {
    const given = env[name];
    env[name] =
      given === undefined || given === '' ? mkdtempSync(join(tmpdir(), `voiceacc-${name}-`)) : refuseSharedCache(given);
  }
}
