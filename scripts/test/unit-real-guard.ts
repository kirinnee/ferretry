/**
 * A UNIT TEST STARTS NO REAL PROCESS, NO REAL SERVER AND WAITS ON NO REAL CLOCK. The first preload of `bunfig.unit.toml`.
 *
 * Three kinds of real work are refused, because each one makes the unit tier slow and dependent on how busy the machine is:
 *   process  `Bun.spawn`, `Bun.spawnSync`, `Bun.$` and every way `node:child_process` starts one
 *   server   `Bun.serve`, `Bun.listen` and a `node:net` or `node:http` server that listens
 *   wait     a timer or sleep over 50 ms that really ran out, or more than two seconds of shorter ones one after another in one
 *            test (a poll that is done in a few turns passes, also on a slow machine)
 *
 * A process or server is refused where it is asked for, so nothing starts. A wait can only be known once it is over, so it
 * fails its test after it (`afterEach`). A refusal the product swallowed fails its test there as well. A timer that is armed
 * and cleared is no wait, neither is one an earlier test left running, and neither is one a fake clock ran: `jest.useFakeTimers`, `installManualClock` and the test host's
 * `fixedClock` all pass.
 *
 * A fake clock is put back by the file that installed it. Every unit file shares one process, so a clock left installed freezes
 * the timers of every later file: the next file's first test puts the real ones back and fails, naming the file that left it.
 *
 * WHAT TO DO INSTEAD: hand the code its port's fake (`@ferretry/kernel/testing`), advance a fake clock, or, when the real
 * process or socket IS what the test proves, put that one case in the package's integration tier.
 *
 * `config/unit-real-allow.txt` lists the files that did this before the guard (`<kinds><TAB><file>`). The list only shrinks:
 * `scripts/ci/unit-real-allow.ts` refuses a line the base branch does not have. `UNIT_REAL_RECORD=<file>` refuses nothing
 * and appends `<kind><TAB><test file><TAB><what><TAB><ms>` to that file instead, which is how the list was made
 * (no `FY_` in the name: `scripts/test/swept.sh` seals those out of a test run).
 */
import { afterEach, beforeEach, jest } from 'bun:test';
import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';

type Kind = 'process' | 'server' | 'wait';

/** The longest single real wait, and the most of them one after another in one test. */
const LONGEST_WAIT_MS = 50;
const LONGEST_TOTAL_MS = 2_000;

const ADVICE: Record<Kind, string> = {
  process: 'use the port’s fake, or put this one case in the integration tier',
  server: 'use the port’s fake, or put this one case in the integration tier',
  wait: 'use a fake clock and advance it',
};

const root = resolve(import.meta.dir, '../..');
const record = process.env.UNIT_REAL_RECORD ?? '';
const listed = new Map<string, readonly string[]>(
  readFileSync(process.env.UNIT_REAL_ALLOW ?? resolve(root, 'config/unit-real-allow.txt'), 'utf8')
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => line.split('\t'))
    .map(([kinds = '', file = '']) => [file, kinds.split(',')]),
);
/** The test file that is running now (Bun points `main` at each file in turn). */
const running = (): string => relative(root, Bun.main);

let refused: string[] = [];
let waitedMs = 0;
/** Which test is running: a timer belongs to the test that armed it, and one it left behind is no later test's wait. */
let testNumber = 0;

/** Whether this file may do `kind`; if not, the refusal is remembered for the test's end and returned. */
function refusal(kind: Kind, what: string, ms = 0, where = ''): Error | undefined {
  const file = running();
  if (record !== '') {
    appendFileSync(record, `${kind}\t${file}\t${what}\t${String(Math.round(ms))}\n`);
    return undefined;
  }
  if (listed.get(file)?.includes(kind) === true) return undefined;
  const sentence = `unit-real-guard: a unit test may not use a real ${kind}: ${what}${where}. ${ADVICE[kind]} (scripts/test/unit-real-guard.ts)`;
  refused.push(sentence);
  return new Error(sentence);
}

const patch = (target: object, name: string, make: (real: (...args: never[]) => unknown) => unknown): void => {
  const real: unknown = Reflect.get(target, name);
  if (typeof real !== 'function') return;
  const guarded = make(real.bind(target) as (...args: never[]) => unknown);
  Reflect.set(target, name, guarded);
};
/** The same function, refused before it runs. `name` is what the sentence calls it. */
const refuseFirst = (target: object, name: string, kind: Kind, label: string): void =>
  patch(target, name, real => (...args: never[]) => {
    const no = refusal(kind, `${label}(${describe(args[0])})`);
    if (no !== undefined) throw no;
    return real(...args);
  });
/** The command, never its arguments: those may be long, and one may be a credential. */
const describe = (first: unknown): string => {
  const command: unknown = Array.isArray(first)
    ? first[0]
    : ((first as { cmd?: unknown[] } | undefined)?.cmd?.[0] ?? first);
  return typeof command === 'string' ? (command.split(/\s/u)[0] ?? '') : '';
};

// Built-in modules are read through `require` so that this changes the one object every later `import` copies its names from.
const require = createRequire(import.meta.url);
const childProcess = require('node:child_process') as object;
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'])
  refuseFirst(childProcess, name, 'process', name);
for (const name of ['spawn', 'spawnSync']) refuseFirst(Bun, name, 'process', `Bun.${name}`);
// The shell has no function prototype and carries its own settings (`cwd`, `nothrow`), so a proxy stands in front of it.
Reflect.set(
  Bun,
  '$',
  new Proxy(Bun.$, {
    apply: (real, self, args) => {
      const no = refusal('process', 'Bun.$');
      if (no !== undefined) throw no;
      return Reflect.apply(real, self, args);
    },
  }),
);
refuseFirst(Bun, 'serve', 'server', 'Bun.serve');
refuseFirst(Bun, 'listen', 'server', 'Bun.listen');
const { Server } = require('node:net') as { Server: { prototype: { listen: (...args: unknown[]) => unknown } } };
const listen = Server.prototype.listen;
Server.prototype.listen = function (this: unknown, ...args: unknown[]) {
  const no = refusal('server', 'net.Server.listen');
  if (no !== undefined) throw no;
  return listen.apply(this, args);
};

/** Bun sets `clock` on `setTimeout` for as long as `jest.useFakeTimers` is on. */
const faked = (): boolean => (globalThis.setTimeout as unknown as { clock?: unknown }).clock === true;
/**
 * Where a timer was armed: the first few frames that are not this file. A timer belongs to the test that was running when it
 * was armed, which is NOT always the test that wrote it: a task an earlier test left running arms its next timer in whichever
 * test is running now. The frames say whose timer it is, so a refusal never has to be guessed at.
 */
const armedAt = (): string => {
  const frames = (new Error().stack ?? '')
    .split('\n')
    .slice(1)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.includes('unit-real-guard'))
    .slice(0, 4);
  return frames.length === 0 ? '' : ` (armed at: ${frames.join(' <- ')})`;
};
/** A real wait of `ms` is over, begun in test number `test`. */
function waited(ms: number, test: number, what: string, where = ''): void {
  if (faked() || test !== testNumber) return;
  const before = waitedMs;
  waitedMs += ms;
  if (ms > LONGEST_WAIT_MS) refusal('wait', `${what} of ${String(ms)} ms`, ms, where);
  else if (before <= LONGEST_TOTAL_MS && waitedMs > LONGEST_TOTAL_MS)
    refusal('wait', `more than ${String(LONGEST_TOTAL_MS)} ms of short waits`, waitedMs);
}
/** Timers that run side by side are one wait: only what comes after the last counted one is added. */
let counted = 0;
const timed = (name: 'setTimeout' | 'setInterval'): void =>
  patch(globalThis, name, real => {
    const guarded = (run: unknown, delay?: number, ...rest: unknown[]) => {
      const ms = Number(delay);
      if (typeof run !== 'function' || !(ms > 1) || faked()) return real(...([run, delay, ...rest] as never[]));
      const test = testNumber;
      const where = armedAt();
      const armedAfter = counted;
      const ran = (...args: unknown[]): unknown => {
        if (ms > LONGEST_WAIT_MS || armedAfter === counted) {
          counted += 1;
          waited(ms, test, name, where);
        }
        return (run as (...given: unknown[]) => unknown)(...args);
      };
      return real(...([ran, delay, ...rest] as never[]));
    };
    return Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(globalThis[name]));
  });
timed('setTimeout');
timed('setInterval');
const slept = (target: object, name: string, label: string): void =>
  patch(target, name, real => (first: unknown, ...rest: unknown[]) => {
    const ms = typeof first === 'number' ? first : 0;
    const test = testNumber;
    const where = armedAt();
    const answer = real(...([first, ...rest] as never[]));
    if (!(answer instanceof Promise)) {
      waited(ms, test, label, where);
      return answer;
    }
    return answer.then(value => {
      waited(ms, test, label, where);
      return value;
    });
  });
slept(Bun, 'sleep', 'Bun.sleep');
slept(Bun, 'sleepSync', 'Bun.sleepSync');
slept(require('node:timers/promises') as object, 'setTimeout', 'timers/promises setTimeout');

const TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const;
const realNow = Date.now;
const realPerformanceNow = Object.getOwnPropertyDescriptor(performance, 'now');
const clock = (): readonly unknown[] => TIMERS.map(name => globalThis[name]);
let realTimers = clock();
/** What the last finished test left behind, and in which file. */
let left = { file: '', now: realNow, faked: false };

beforeEach(() => {
  const { file } = left;
  if (file === running()) return;
  // A clock this file installed itself while it loaded is another function than the one the last file ended with.
  const byHand = left.now !== realNow && Date.now === left.now;
  const byJest = left.faked && faked();
  if (!byHand && !byJest) return;
  if (byJest) jest.useRealTimers();
  TIMERS.forEach((name, at) => Reflect.set(globalThis, name, realTimers[at]));
  Date.now = realNow;
  if (realPerformanceNow === undefined) Reflect.deleteProperty(performance, 'now');
  else Object.defineProperty(performance, 'now', realPerformanceNow);
  throw new Error(`unit-real-guard: ${file} left its fake clock installed; restore it in its afterEach or afterAll`);
});

afterEach(() => {
  left = { file: running(), now: Date.now, faked: faked() };
  if (Date.now === realNow && !left.faked) realTimers = clock();
  const said = refused;
  refused = [];
  waitedMs = 0;
  testNumber += 1;
  if (said.length > 0) throw new Error([...new Set(said)].join('\n'));
});
