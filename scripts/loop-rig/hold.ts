/** Lets a test say "this machine has no memory left": while the file HOLD stands beside this one, the daemon reads 1 % free. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plugin } from 'bun';
const flag = join(import.meta.dir, 'HOLD');
plugin({
  name: 'rig-hold',
  setup(build) {
    build.onLoad({ filter: /adapters\/machine-pressure\.ts$/u }, ({ path }) => {
      const text = readFileSync(path, 'utf8');
      const next = text.replace('freemem() / totalmem()', `(require('node:fs').existsSync(${JSON.stringify(flag)}) ? 0.01 : freemem() / totalmem())`);
      if (next === text) throw new Error('the rig could not take hold of the memory reading');
      return { contents: next, loader: 'ts' };
    });
  },
});
