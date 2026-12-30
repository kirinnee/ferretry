import { readFileSync } from 'node:fs';
import './clock-ahead-preload.ts';

/** A test's seam at the process boundary: the board looks every second and not every minute, on a clock that can be set ahead (`clock-ahead-preload.ts`). */
const SLOW = 'BOARD_SWEEP_INTERVAL_MS = 60_000';
Bun.plugin({
  name: 'quick-sweep',
  setup(build) {
    build.onLoad({ filter: /board\/daemon\/lib\/board\/sweep\.ts$/u }, ({ path }) => {
      const contents = readFileSync(path, 'utf8');
      if (!contents.includes(SLOW)) throw new Error(`the quick sweep does not find ${SLOW}`);
      return { contents: contents.replace(SLOW, 'BOARD_SWEEP_INTERVAL_MS = 1_000'), loader: 'ts' };
    });
  },
});
