// Walk only, never committed to the branch. The clock by hand, and how full the computer looks.
import { readFileSync } from 'node:fs';
import path from 'node:path';
const FILE = process.env.HAND_FILE ?? path.join(path.dirname(process.env.FY_HOME ?? '/nowhere/x'), 'hand.json');
const Real = Date;
let off = 0;
const read = (): void => {
  try {
    off = Number(JSON.parse(readFileSync(FILE, 'utf8')).off) || 0;
  } catch {}
};
read();
const now = (): number => Real.now() + off;
const shifted: any = new Proxy(Real, {
  construct: (target, args) => (args.length === 0 ? new target(now()) : Reflect.construct(target, args)),
  apply: target => new target(now()).toString(),
  get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
});
globalThis.Date = shifted;
const setT = globalThis.setTimeout, setI = globalThis.setInterval, clrT = globalThis.clearTimeout, clrI = globalThis.clearInterval;
class Long {
  constructor(public due: number, public fn: () => void, public every: number | undefined) {}
  ref() { return this; }
  unref() { return this; }
  hasRef() { return false; }
  refresh() { return this; }
  [Symbol.toPrimitive]() { return 0; }
}
const longs = new Set<Long>();
if (process.env.HAND_FILE === undefined) {
  // Waits of 20 s and more follow the hand; the short ones stay real.
  const put = (fn: any, ms: number, args: unknown[], every: boolean) => {
    const each = new Long(now() + ms, () => fn(...args), every ? ms : undefined);
    longs.add(each);
    return each;
  };
  globalThis.setTimeout = ((fn: any, ms = 0, ...args: unknown[]) => (ms >= 20_000 ? put(fn, ms, args, false) : setT(fn, ms, ...args))) as never;
  globalThis.setInterval = ((fn: any, ms = 0, ...args: unknown[]) => (ms >= 20_000 ? put(fn, ms, args, true) : setI(fn, ms, ...args))) as never;
  globalThis.clearTimeout = ((it: any) => (it instanceof Long ? void longs.delete(it) : clrT(it))) as never;
  globalThis.clearInterval = ((it: any) => (it instanceof Long ? void longs.delete(it) : clrI(it))) as never;
}
setI(() => {
  read();
  const at = now();
  for (const each of [...longs]) {
    if (each.due > at) continue;
    if (each.every === undefined) longs.delete(each);
    else each.due = at + each.every;
    try { each.fn(); } catch (error) { console.error('hand: a timer threw', error); }
  }
}, 100).unref();
if (process.env.HAND_FILE === undefined)
  Bun.plugin({
    name: 'hand-pressure',
    setup(build) {
      build.onLoad({ filter: /host\/adapters\/machine-pressure\.ts$/ }, () => ({
        loader: 'ts',
        contents: `import { readFileSync } from 'node:fs';
export function machinePressure() {
  let free = 0.6;
  try { free = JSON.parse(readFileSync(${JSON.stringify(FILE)}, 'utf8')).free ?? 0.6; } catch {}
  return { loadPerCpu: 0.1, freeMemoryRatio: free, daemonRssBytes: 300 * 1024 * 1024 };
}`,
      }));
      build.onLoad({ filter: /host\/adapters\/proc-io-pressure\.ts$/ }, args => ({
        loader: 'ts',
        contents: readFileSync(args.path, 'utf8').replaceAll("'/proc/pressure/", "'/proc/no-pressure/"),
      }));
    },
  });
