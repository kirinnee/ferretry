/**
 * The hash of a plugin's CLIENT half as this release compiled it (docs/code-plugins.md): SHA-256 over every file under
 * the package's `app/` folder, as `path NUL bytes NUL` in path order. The daemon lists it in its signed plugin list, so
 * an app that holds the same hash uses its own copy at once, and one that does not fetches that exact version. One
 * fact, one owner: `entries` is the only place the hash is computed, and the daemon only repeats what this wrote.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkspacePackage } from './workspace.ts';

/** The folder a plugin's client half lives in. */
const APP_FOLDER = 'app';

/** `undefined` when the package has no `app/` folder (no client half). */
export function clientHalfHash(pkg: WorkspacePackage): string | undefined {
  const glob = new Bun.Glob(`${APP_FOLDER}/**/*`);
  const files = [...glob.scanSync({ cwd: pkg.dir, onlyFiles: true })]
    .map(match => match.split('\\').join('/'))
    .filter(path => !path.includes('node_modules/'))
    .sort();
  if (files.length === 0) return undefined;
  const hash = createHash('sha256');
  for (const path of files) {
    hash
      .update(path)
      .update('\0')
      .update(readFileSync(join(pkg.dir, path)))
      .update('\0');
  }
  return hash.digest('hex');
}
