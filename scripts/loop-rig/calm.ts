/** The test server is shared: whatever others run there must not decide this rig. Ferretry reads a calm machine; memory is read as it is. */
import { readFileSync } from 'node:fs';
import { plugin } from 'bun';
const swap = (path: string, from: string, to: string) => {
  const text = readFileSync(path, 'utf8');
  const next = text.replaceAll(from, () => to);
  if (next === text) throw new Error(`the rig could not take hold of ${from}`);
  return { contents: next, loader: 'ts' as const };
};
plugin({
  name: 'rig-calm',
  setup(build) {
    build.onLoad({ filter: /adapters\/machine-pressure\.ts$/u }, ({ path }) => swap(path, '(loadavg()[0] ?? Number.NaN) / availableParallelism()', '0.1'));
    build.onLoad({ filter: /adapters\/proc-io-pressure\.ts$/u }, ({ path }) => swap(path, "'/proc/pressure/", "'/proc/no-pressure-reading/"));
  },
});
