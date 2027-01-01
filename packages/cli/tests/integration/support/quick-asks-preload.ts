import { readFileSync } from 'node:fs';

/** A test's seam at the process boundary: the daemon looks at its waiting questions every second and not every thirty. */
const SLOW = 'SNOOZE_WAKE_MS = 30_000';
Bun.plugin({
  name: 'quick-asks',
  setup(build) {
    build.onLoad({ filter: /asks\/daemon\/index\.ts$/u }, ({ path }) => {
      const contents = readFileSync(path, 'utf8');
      if (!contents.includes(SLOW)) throw new Error(`the quick look does not find ${SLOW}`);
      return { contents: contents.replace(SLOW, 'SNOOZE_WAKE_MS = 1_000'), loader: 'ts' };
    });
  },
});
