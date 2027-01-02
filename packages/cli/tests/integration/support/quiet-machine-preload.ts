import { readFileSync } from 'node:fs';

/**
 * A test's seam at the process boundary: no start waits because the machine is busy, for a test of what a start does and not of when it
 * begins. The start still goes through the line's own question; only the answer of the machine's guard is set.
 */
const HOLDS = 'const holdStarts = daemonMemory || memory || load || disk || lagMs > this.limits.holdLagMs;';
Bun.plugin({
  name: 'quiet-machine',
  setup(build) {
    build.onLoad({ filter: /kernel\/host\/lib\/machine-load-guard\.ts$/u }, ({ path }) => {
      const contents = readFileSync(path, 'utf8');
      if (!contents.includes(HOLDS)) throw new Error(`the quiet machine does not find ${HOLDS}`);
      return { contents: contents.replace(HOLDS, 'const holdStarts = false;'), loader: 'ts' };
    });
  },
});
