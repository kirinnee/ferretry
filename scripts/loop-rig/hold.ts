/** Lets a test say "this machine has no memory left": while the file HOLD stands beside this one, the daemon reads 1 % free.
 * The test server is shared, so the load others make there is read as calm: it must not decide this rig. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { plugin } from 'bun';
const flag = join(import.meta.dir, 'HOLD');
const swap = (path: string, pairs: [string, string][]) => {
  let text = readFileSync(path, 'utf8');
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`the rig could not take hold of ${from}`);
    text = text.replaceAll(from, () => to);
  }
  return { contents: text, loader: 'ts' as const };
};
plugin({
  name: 'rig-hold',
  setup(build) {
    build.onLoad({ filter: /adapters\/machine-pressure\.ts$/u }, ({ path }) =>
      swap(path, [
        ['freemem() / totalmem()', `(require('node:fs').existsSync(${JSON.stringify(flag)}) ? 0.01 : freemem() / totalmem())`],
        ['(loadavg()[0] ?? Number.NaN) / availableParallelism()', '0.1'],
      ]),
    );
    build.onLoad({ filter: /adapters\/proc-io-pressure\.ts$/u }, ({ path }) => swap(path, [["'/proc/pressure/", "'/proc/no-pressure-reading/"]]));
  },
});
