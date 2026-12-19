import type { DaemonImplementation } from '../manifest/implement.ts';
import { copiedClock } from './adapters/clock.ts';
import { nodeFs } from './adapters/node-fs.ts';
import { bunSpawn, bunWorkers } from './adapters/process.ts';
import { nodeTempDirs } from './adapters/temp-dir.ts';
import { createNodeHostFs } from './state/host-fs.ts';
import { PRODUCT_BINARIES } from './binaries.ts';
import { checkHost, EXIT_CHECK_FAILED, processAlive, tcpProbe } from './check.ts';
import { inEffectConfigReader } from './check-config.ts';
import { checkDeadlineMs, loadRegistry, runPluginChecks } from './check-plugins.ts';
import { OLD_RECEIPT_FILE_NAME, oldReceiptsSentence } from './receipts/receipts-db.ts';
import { type CoreDumpState } from './adapters/core-dumps.ts';
import { coreDumpCheckLine } from './core-dump-line.ts';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface CheckRun {
  readonly home: string;
  readonly host: string;
  readonly port: number;
  readonly daemonName: string;
  readonly version: string;
  /** What the kernel says about core dumps right now; absent: no line (a suite that does not ask). `fyd` passes the real read. */
  readonly coreDumps?: () => CoreDumpState;
  /** Reads the plugin registry. Called only AFTER the home and address lines are out, so a registry that fails to load costs a line, not the verdict. */
  readonly loadImplementations: () => Promise<readonly DaemonImplementation[]>;
}

/** How long the registry may take to load before the host stops the check (the per-plugin deadline comes after). */
const REGISTRY_LOAD_DEADLINE_MS = 30_000;
/** How long the process may linger once the check has answered. */
const LINGER_MS = 3000;
/** How long the removal of leftover temp directories may take once the exit has started. */
const REMOVAL_BACKSTOP_MS = 1000;

/**
 * The base environment of every child the check starts: its PATH and nothing else of the daemon's environment, so a
 * selftest's child never inherits a token, an API key or a session credential.
 */
export function checkChildEnvironment(env: Readonly<Record<string, string | undefined>>): { readonly PATH: string } {
  return { PATH: env.PATH ?? '/usr/bin:/bin' };
}

/** `fyd --check` with the real adapters: prints to stdout and returns the exit code. */
export async function runCheck(run: CheckRun): Promise<number> {
  const { home, host, port } = run;
  // The kernel's own timer and exit, taken before any plugin code is imported or run: a plugin that patches the
  // globals afterwards (or at import) cannot reach what these hold.
  const arm = globalThis.setTimeout;
  const disarm = globalThis.clearTimeout;
  const exit = process.exit.bind(process);
  const nowMs = Date.now.bind(Date);
  const tempDirs = nodeTempDirs(home);
  const stopAt = (ms: number, code: number, message?: string, say?: (line: string) => void): (() => void) => {
    const timer = arm(() => {
      if (message !== undefined) say?.(message);
      // Remove what a late selftest recreated, but never let the removal itself keep the process: a backstop exits.
      arm(() => exit(code), REMOVAL_BACKSTOP_MS).unref();
      void tempDirs.removeAll().finally(() => exit(code));
    }, ms);
    timer.unref();
    return () => disarm(timer);
  };
  const code = await checkHost({
    fs: nodeFs(() => crypto.randomUUID()),
    home,
    host,
    port,
    daemonName: run.daemonName,
    probe: tcpProbe,
    alive: processAlive,
    say: line => void process.stdout.write(`${line}\n`),
    plugins: async (say, verdict) => {
      if (run.coreDumps !== undefined) say(coreDumpCheckLine(run.coreDumps()));
      // The file the previous receipt model left is never opened or converted: said once, with what it means. The home and
      // address verdict stands.
      const left = await stat(join(home, OLD_RECEIPT_FILE_NAME)).then(
        () => true,
        () => false,
      );
      if (left) say(`receipts     ! ${oldReceiptsSentence(OLD_RECEIPT_FILE_NAME)}`);
      // Armed BEFORE the plugins are imported or asked anything, so `--check` can never hang on one of them.
      // A check that did not finish failed: its exit is the home and address verdict, or EXIT_CHECK_FAILED over a 0.
      const failedExit = verdict === 0 ? EXIT_CHECK_FAILED : verdict;
      const stopLoading = stopAt(
        REGISTRY_LOAD_DEADLINE_MS,
        failedExit,
        'plugins      ! the plugin registry did not load in time',
        say,
      );
      const implementations = await loadRegistry(run.loadImplementations, say);
      stopLoading();
      if (implementations === undefined) return;
      stopAt(
        checkDeadlineMs(implementations),
        failedExit,
        'plugins      ! the plugin checks did not finish in time',
        say,
      );
      await runPluginChecks(
        {
          implementations,
          facts: { home, host, port, version: run.version, platform: process.platform, arch: process.arch },
          workers: bunWorkers(),
          spawn: bunSpawn(checkChildEnvironment(process.env)),
          // Read-only: a probe's `enabledBy` reads its plugin's own file as boot would put it into effect.
          config: inEffectConfigReader({ home, fs: createNodeHostFs(), binary: PRODUCT_BINARIES.client }),
          tempDirs,
          clock: copiedClock(arm, disarm, nowMs),
        },
        say,
      );
    },
  });
  // A selftest that timed out may recreate its directory after the kernel removed it: remove what is left on the normal
  // exit path too, where no timer would run.
  await tempDirs.removeAll().catch(() => {});
  // A selftest that timed out may still hold a native thread or recreate its directory: stop it shortly after the verdict.
  stopAt(LINGER_MS, code);
  return code;
}
