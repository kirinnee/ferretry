import { readFileSync } from 'node:fs';

/** A test's seam at the process boundary: the daemon looks every second and not every thirty whether the ferret of a question that waits has ended. */
const SLOW = 'LOOK_MS = 30_000';
Bun.plugin({
  name: 'quick-held-calls',
  setup(build) {
    build.onLoad({ filter: /kernel\/host\/bypass\/bypass\.ts$/u }, ({ path }) => {
      const contents = readFileSync(path, 'utf8');
      if (!contents.includes(SLOW)) throw new Error(`the quick look does not find ${SLOW}`);
      return { contents: contents.replace(SLOW, 'LOOK_MS = 1_000'), loader: 'ts' };
    });
  },
});
