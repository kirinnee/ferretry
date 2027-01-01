import { readFileSync } from 'node:fs';

/** A test's seam at the process boundary: the daemon looks every three seconds, not every thirty, whether the ferret of a question that waits has ended.
 *  Three, so that a press which is refused ends before its question goes (the daemon leaves it two). */
const SLOW = 'LOOK_MS = 30_000';
Bun.plugin({
  name: 'quick-held-calls',
  setup(build) {
    build.onLoad({ filter: /kernel\/host\/bypass\/bypass\.ts$/u }, ({ path }) => {
      const contents = readFileSync(path, 'utf8');
      if (!contents.includes(SLOW)) throw new Error(`the quick look does not find ${SLOW}`);
      return { contents: contents.replace(SLOW, 'LOOK_MS = 3_000'), loader: 'ts' };
    });
  },
});
