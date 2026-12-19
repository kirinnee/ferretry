/**
 * EVERY TEST TIER RUNS OFFLINE, AND A TEST DAEMON DIES WITH THE TEST THAT STARTED IT.
 *
 * Preloaded by every `bunfig.*.toml` (the test process itself) and by `testDaemon` below (each `fyd` a test boots):
 *
 * - THE SWITCHES. `scripts/ci/test.sh` exports the four that keep a booted daemon from following the model catalog,
 *   asking the hosted relay directory, reading local models or checking for updates; they default here too, so a
 *   developer's `bun test` is as offline as CI. A test that wants one sets the variable itself, and that wins.
 * - THE GUARD. In this process, a `fetch` or `WebSocket` to the hosted relay (`ferretry-hosted-relay.*.workers.dev`)
 *   is refused outright and, when `FY_OFFLINE_VIOLATIONS_FILE` names a file, appended to it as a line, so a test can
 *   assert a CHILD daemon never tried. A code path that forgets the switch fails loudly in the test that took it
 *   instead of quietly creating a daemon id on the production relay (which then wakes forever).
 * - DIES WITH ITS PARENT. When `FY_TEST_PARENT_PID` names a process, this one stops once that process is gone: SIGTERM,
 *   then SIGKILL five seconds later. A test killed before its teardown ran (a timeout, a crash, `kill -9`) therefore
 *   leaves no daemon behind.
 */
import { appendFileSync } from 'node:fs';

const OFFLINE = {
  FY_MODEL_CATALOG: 'off',
  FY_LOCAL_MODELS: 'off',
  FY_RELAY_DIRECTORY_ORIGIN: 'off',
  FY_UPDATE_CHECK: 'off',
} as const;
for (const [name, value] of Object.entries(OFFLINE)) process.env[name] ??= value;

/** The hosted relay's host: a workers.dev address named `ferretry-hosted-relay`. */
export const FORBIDDEN_TEST_HOST = /(^|\.)ferretry-hosted-relay\.[a-z0-9-]+\.workers\.dev$/u;

function refuse(address: string): void {
  let host = '';
  try {
    host = new URL(address).hostname;
  } catch {
    // A relative or malformed address cannot be the hosted relay; the real call says why it fails.
  }
  if (!FORBIDDEN_TEST_HOST.test(host)) return;
  const file = process.env.FY_OFFLINE_VIOLATIONS_FILE;
  if (file !== undefined && file !== '') {
    try {
      appendFileSync(file, `${host}\n`);
    } catch {
      // The refusal below still stands; a record that cannot be written must not hide it.
    }
  }
  throw new TypeError(`tests run offline: refusing to reach ${host} (offline-guard.ts)`);
}

const realFetch = globalThis.fetch;
const guardedFetch = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  try {
    refuse(input instanceof Request ? input.url : String(input));
  } catch (error) {
    return Promise.reject(error);
  }
  return realFetch(input, init);
};
globalThis.fetch = Object.assign(guardedFetch, realFetch) as typeof fetch;

const RealWebSocket = globalThis.WebSocket;
class GuardedWebSocket extends RealWebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    refuse(String(url));
    super(url, protocols);
  }
}
globalThis.WebSocket = GuardedWebSocket as unknown as typeof WebSocket;

const parent = Number(process.env.FY_TEST_PARENT_PID ?? '');
if (Number.isInteger(parent) && parent > 1) {
  const gone = (): boolean => {
    try {
      process.kill(parent, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  };
  const watch = setInterval(() => {
    if (!gone()) return;
    clearInterval(watch);
    process.kill(process.pid, 'SIGTERM');
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 5000).unref();
  }, 1000);
  watch.unref();
}
