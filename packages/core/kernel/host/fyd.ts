/**
 * `fyd` — the daemon entry (§8: at most 150 lines, names no subsystem; `host-files`). Everything a plugin adds comes
 * from the generated registry; everything IO from the kernel's adapters.
 */
import { clearYamlLogSwitches } from '@ferretry/std/yaml';
import { chmod, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import pkg from '../package.json' with { type: 'json' };
import { childEnvironments } from './adapters/process.ts';
import { closeCoreDumpsAtStart, readCoreDumpState } from './adapters/core-dumps.ts';
import { answerArguments, EXIT_USAGE } from './arguments.ts';
import { type GeneratedRegistry, pluginBuildFacts } from './generated-registry.ts';
import { PRODUCT_BINARIES } from './binaries.ts';
import { isChildWord, runChildWord } from './hosted/entry.ts';
import { runCheck } from './check-run.ts';
import { bootLog } from './boot-log.ts';
import { drainOnExit, fileLogWriter } from './log-writer.ts';
import { bootHost } from './host.ts';
import { withNixFolders } from './nix-path.ts';
import { refuseTryBoot } from './try-boot.ts';
import { listenLocal } from './listener.ts';
import { operatorLimits } from './operator-limits.ts';
import { holdUntilStopped, startedByLaunchd } from './refusal-hold.ts';
import { filterByLevel, renderSettings, settingsForRun } from './home-settings.ts';
import { exitWithParent, stopWhenStarted } from './stop-signals.ts';
import { reportStart } from './start-report.ts';
import { bootTimings } from './session/timings.ts';
import { bundledInstructionText, fileLogSink, realAdapters } from './wiring.ts';
/** The manifest's version, which `scripts/release/bump.sh` stamps; the JSON import is bundled into the compiled binary. */
const VERSION = pkg.version;
/** The client's binary name: the `bin` key of `packages/cli/package.json` (see `binaries.ts`), unless the operator names it. */
const BINARY = process.env.FY_BINARY_NAME ?? PRODUCT_BINARIES.client;

async function main(): Promise<number> {
  // FIRST: the yaml library prints what it parses when these are set, and a config may hold a credential.
  clearYamlLogSwitches();
  // SECOND: no core file may ever hold what this process learns (docs/secrets.md).
  closeCoreDumpsAtStart(line => void process.stderr.write(`fyd: ${line}\n`));
  exitWithParent(process.env); // an update's probe (FY_EXIT_WITH_PARENT=<pid>) ends with its parent
  if (isChildWord(process.argv)) return await runChildWord(process.argv); // a plugin's child or a hosted process, not a daemon
  // The command line is answered BEFORE anything with a side effect: a query (--version, --help) stays a query.
  const usage = { daemonName: PRODUCT_BINARIES.daemon, clientName: BINARY, version: VERSION };
  const answer = answerArguments(process.argv.slice(2), usage);
  if (answer.kind === 'print' || answer.kind === 'refuse') {
    (answer.kind === 'print' ? process.stdout : process.stderr).write(`${answer.text}\n`);
    return answer.exitCode;
  }
  if (answer.overrides.configFile !== undefined) {
    process.stderr.write(
      `${usage.daemonName}: --config is not an option in 5.0: configuration is read from $FY_HOME/config/ (one file per building block), so there is no single document to point at. Remove --config from the unit file or script that passes it.\n`,
    );
    return EXIT_USAGE;
  }
  const loadImplementations = async () =>
    ((await import('../src/generated/plugins.ts')) as unknown as GeneratedRegistry).daemonImplementations;
  const resolved = await settingsForRun(process.env, answer.overrides, homedir(), loadImplementations);
  if (resolved.kind === 'refused') {
    process.stderr.write(`${usage.daemonName}: ${resolved.sentence}\n`);
    return EXIT_USAGE;
  }
  if (answer.kind === 'print-config') {
    process.stdout.write(`${renderSettings(resolved.settings).join('\n')}\n`);
    return 0;
  }
  const tryExit = refuseTryBoot(process.env, resolved.settings.port.value, usage.daemonName);
  if (tryExit !== undefined) return tryExit;
  const home = resolved.settings.home.value;
  if (answer.kind === 'check') {
    // The registry is read here, and to find which plugin owns the home's port file, so the plugins' preflights, selftests
    // and workers can be asked, and only AFTER the home and address verdict is printed: a module that fails costs a line.
    return await runCheck({
      home,
      host: resolved.settings.host.value,
      port: resolved.settings.port.value,
      daemonName: usage.daemonName,
      version: VERSION,
      coreDumps: readCoreDumpState,
      loadImplementations,
    });
  }
  // §9.3: nothing is written before the home is decided (a v4 home has a `logs/fyd.log`): dropped until `onHomeOpened`.
  const writer = fileLogWriter(`${home}/logs/fyd.log`);
  drainOnExit(writer, `${home}/logs/fyd.log`); // every exit path (refused boot, failed stop, crash) keeps its last lines
  const log = bootLog(writer.append);
  const sink = filterByLevel(fileLogSink(log.append), resolved.settings.logLevel.value);
  // R247: read once; a value that would lengthen anything refuses the boot, a shortened one is said once.
  const timings = bootTimings(process.env.FYD_TEST_TIMINGS, line => {
    process.stderr.write(`fyd: ${line}\n`);
    sink({ level: 'warn', scope: 'kernel', message: line });
  });
  if (!timings.ok) {
    process.stderr.write(`${timings.sentence}\n`);
    return 78;
  }
  const limits = operatorLimits(process.env);
  if (!limits.ok) {
    process.stderr.write(`fyd: ${limits.sentence}\n`);
    return 78;
  }
  // Written by `scripts/gen/registries.ts` (git-ignored). A LITERAL path: `bun build --compile` bundles only what it can read.
  // Nix's folders go at the END of the daemon's own path, and so of every ferret's, when they exist (a Nix put in later: next start).
  process.env.PATH = withNixFolders(process.env.PATH ?? '/usr/bin:/bin', homedir(), home === `${homedir()}/.ferretry`);
  const registry = (await import('../src/generated/plugins.ts')) as unknown as GeneratedRegistry;
  const starting = bootHost({
    home,
    version: VERSION,
    binaries: { ...PRODUCT_BINARIES, client: BINARY },
    implementations: registry.daemonImplementations,
    instructionText: await bundledInstructionText(),
    adapters: realAdapters(home, sink, {
      binary: BINARY,
      release: VERSION,
      loopHealth: { watchdogLimitMs: limits.watchdogLimitMs },
      childEnv: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homedir() },
      ...childEnvironments(process.env),
    }),
    ...pluginBuildFacts(registry),
    contractHash: (id, surface) =>
      (surface === 'member' ? registry.contractHashes?.[id]?.member : registry.contractHashes?.[id]?.effective) ??
      'unhashed',
    timings: timings.timings,
    onHomeOpened: log.open,
    backgroundDelayMs: limits.backgroundDelayMs,
    pid: process.pid,
    listen: async host =>
      await listenLocal(host, {
        home,
        port: resolved.settings.port.value,
        hostname: resolved.settings.host.value,
        pid: process.pid,
        version: VERSION,
        write: (path, text) => writeFile(path, text, { mode: 0o600 }),
        chmod: (path, mode) => chmod(path, mode),
        remove: path => rm(path, { force: true }),
      }),
  });
  // The stop is bounded (jobs.ts, stop-signals.ts); a job that ignored its signal never keeps the process alive.
  const stopped = stopWhenStarted(starting, line => process.stderr.write(line));
  const outcome = await starting;
  if (outcome.kind === 'refused') {
    process.stderr.write(`${outcome.sentence}\n`);
    // Under launchd an exit is a respawn every 10 s, so a refused home is held idle instead (see `holdUntilStopped`).
    return outcome.cause === 'home' && startedByLaunchd(process.env) ? await holdUntilStopped(78, stopped) : 78;
  }
  await reportStart(outcome.host, VERSION, line => process.stderr.write(line));
  await stopped;
  await writer.flush();
  process.exit(0);
}

process.exitCode = await main();
