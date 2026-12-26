import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Where the daemon and the plugins RAISE something for the owner: a notice, an approval, a request, an agenda item or a push. Found by
 * what a raise looks like in a production file, not by a list somebody keeps: a new raiser is found the day it is written.
 *
 * The shapes (each is proven against a made-up raiser in `notice-raisers.test.ts`):
 *   - `raisedBy: 'daemon'` / `raisedBy: 'agent'` in a raise's own fields;
 *   - a call `.raise(x)`, `.raiseRequest(x)` or `.raiseAgenda(x)` with an argument (`wake.raise()` has none and raises nothing);
 *   - a push: `.buzz(x)` with an argument.
 */
export const RAISE_SHAPES: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "raisedBy: 'daemon' | 'agent'", pattern: /\braisedBy:\s*'(?:daemon|agent)'/u },
  {
    name: '.raise(…) / .raiseRequest(…) / .raiseAgenda(…)',
    pattern: /\.(?:raise|raiseRequest|raiseAgenda)\(\s*[^)\s]/u,
  },
  { name: '.buzz(…)', pattern: /\.buzz\(\s*[^)\s]/u },
  { name: '.buzz() (the push function a part holds)', pattern: /\.buzz\(\s*\)/u },
];

/** The repository's root, from this file's own place (`packages/core/asks/tests/support`). */
export const REPOSITORY = join(import.meta.dir, '../../../../..');

/** The daemon part of every core package and plugin, and the kernel's host (which raises the held-change Request). */
const PRODUCTION_DAEMON = [
  'packages/core/*/daemon/**/*.ts',
  'packages/plugins/*/daemon/**/*.ts',
  'packages/core/kernel/host/**/*.ts',
];
const NOT_PRODUCTION = /(^|\/)(tests|app|testing|node_modules|cli|contract)\/|\.d\.ts$|\.test\.ts$/u;

/** Every production file of a daemon part (or of the kernel's host) that raises something for the owner, relative to `root`. */
export function findRaisers(root: string = REPOSITORY): readonly string[] {
  const found = new Set<string>();
  for (const glob of PRODUCTION_DAEMON)
    for (const path of new Bun.Glob(glob).scanSync({ cwd: root, onlyFiles: true })) {
      if (NOT_PRODUCTION.test(path)) continue;
      const source = readFileSync(join(root, path), 'utf8');
      if (RAISE_SHAPES.some(shape => shape.pattern.test(source))) found.add(path);
    }
  return [...found].sort();
}
