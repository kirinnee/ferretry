/**
 * `kernel.updateHost` on the real machine (today's update module: `HostInstallFacts` seams and `CliUpdateLauncher`).
 * The launch is the one command, detached and unreferenced in its own process group, so nothing that signals the
 * daemon's group reaches the update and it outlives the daemon's restart.
 */
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  type ExecutableFacts,
  type PreviewRun,
  previewUpdateEnvironment,
  type UpdateHostPort,
  type UpdateLaunchOutcome,
} from '../../contract/ports.ts';
import { launchedFolder } from '../launched-folder.ts';
import { pluginStateRoot } from '../state/state-port.ts';
import { HomeCopiesOnDisk } from './home-copies.ts';

/**
 * The client verb the launch runs: `<fy> update --run --yes --to <target> --report <file>`. `update` is the fy shell's own
 * verb, so it works with Updates off. `--yes` is the consent the person gave in the app: the child has no terminal to ask at,
 * and without it every update from the app ends as "Pass --yes to confirm off a terminal". It allows no newer major.
 */
const UPDATE_LAUNCH_VERB: readonly string[] = Object.freeze(['update', '--run', '--yes']);

/** The client verb a restart launch runs: `<fy> daemon restart` (ferrets keep running through it). */
const RESTART_LAUNCH_VERB: readonly string[] = Object.freeze(['daemon', 'restart']);

/** The operator / CI switch that keeps a compiled daemon off GitHub (`docs/updating.md`, `scripts/ci/test.sh`). */
const UPDATE_CHECK_SWITCH = 'FY_UPDATE_CHECK';

/** A release number as GitHub tags it: `5.1.0`, `v5.1.0`, `5.1.0-rc.1`. */
const RELEASE = /^v?[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(?:-[0-9A-Za-z.]{1,40})?$/u;

/** Starts a detached child with all three streams on `logFile` (appended, 0600), and answers its pid. A suite watches the call instead. */
type DetachedUpdateSpawn = (
  argv: readonly string[],
  options: { readonly environment: Readonly<Record<string, string | undefined>>; readonly logFile: string },
) => number;

/** Beside the report: the process of the preview update started last. The daemon that started it is stopped by it. */
const PREVIEW_RUN_FILE = 'preview-run.json';
const PreviewRunSchema = z.object({
  pid: z.number().int().positive(),
  start: z.string().min(1),
  at: z.string().min(1),
});

/** One line of `/proc`, or the file of a few fields this host wrote itself; `undefined` when it is not there. */
const smallFile = async (path: string): Promise<string | undefined> =>
  await readFile(path, 'utf8').catch(() => undefined);

/** The start time of a process, field 22 of `/proc/<pid>/stat`: with the pid it names one process, also after the number is used again. */
async function startTimeOf(pid: number): Promise<string | undefined> {
  const stat = await smallFile(`/proc/${String(pid)}/stat`);
  // The program's name stands in brackets and may hold blanks: the fields are counted after the last bracket. A dead one that
  // nobody has collected yet (`Z`) does not run.
  const fields = stat?.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fields?.[0] === 'Z' ? undefined : fields?.[19];
}

/** The service a cgroup file puts this process in: the last name on its unified line, when it is a service. */
export function serviceOfCgroup(text: string): string | undefined {
  const last = /^0::(\/.*)$/mu.exec(text)?.[1]?.split('/').at(-1);
  return last?.endsWith('.service') === true ? last : undefined;
}

function spawnDetached(
  argv: readonly string[],
  options: { readonly environment: Readonly<Record<string, string | undefined>>; readonly logFile: string },
): number {
  const log = openSync(options.logFile, 'a', 0o600);
  try {
    const child = Bun.spawn([...argv], {
      stdin: 'ignore',
      stdout: log,
      stderr: log,
      env: { ...options.environment },
      // Its own process group, so nothing that signals the daemon's group reaches the update.
      detached: true,
    });
    child.unref();
    return child.pid;
  } finally {
    // The child holds its own copy of the descriptor; the daemon's is not needed past the spawn.
    closeSync(log);
  }
}

/**
 * Where the plugin's own declared files are, as paths INSIDE its state folder (the `path` of its declared state defs
 * `report` and `log`). The host never spells either path itself: it takes what the plugin declared.
 */
/** A declared path that could leave the state folder or name more than one file: a `..` segment or a `*`. */
const unsafeDeclaredPath = (path: string): boolean => path.includes('*') || path.split(/[\\/]/u).includes('..');

export interface UpdateHostFiles {
  readonly report: string;
  readonly log: string;
}

export interface UpdateHostOptions {
  readonly home: string;
  /** The client's binary name (single-sourced, `fy`): it sits beside the daemon's executable. */
  readonly binary: string;
  readonly release: string;
  readonly process?: Omit<ExecutableFacts, 'resolvedExecPath'>;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly spawn?: DetachedUpdateSpawn;
  readonly resolveLink?: (path: string) => Promise<string>;
}

/** The port for one plugin: its report and log live where its declared state files say, in its own state folder. */
export function updateHostFor(options: UpdateHostOptions): (plugin: string, files: UpdateHostFiles) => UpdateHostPort {
  const facts = options.process ?? {
    argv0: process.argv0,
    execPath: process.execPath,
    main: Bun.main,
    workingDirectory: process.cwd(),
    platform: process.platform,
  };
  const spawn = options.spawn ?? spawnDetached;
  const resolveLink = options.resolveLink ?? (async (path: string) => await realpath(path));
  const environment = options.environment ?? process.env;
  const copies = new HomeCopiesOnDisk(options.home);
  return (plugin, files) => {
    if (unsafeDeclaredPath(files.report) || unsafeDeclaredPath(files.log))
      return undeclaredUpdateHost(
        plugin,
        options.release,
        `${plugin} declared a report or log path that is not one file inside its own state folder.`,
      );
    const directory = pluginStateRoot(options.home, plugin);
    const compiled = facts.main.startsWith('/$bunfs/');
    const runFile = join(directory, dirname(files.report), PREVIEW_RUN_FILE);
    /** Starts `<fy> <verb…>` detached, its output appended to the plugin's declared log. */
    const launch = async (
      verb: readonly string[],
      variables: Readonly<Record<string, string | undefined>> = environment,
    ): Promise<
      { readonly kind: 'started'; readonly pid: number } | { readonly kind: 'failed'; readonly reason: string }
    > => {
      const client = join(launchedFolder(facts), options.binary);
      try {
        // today's ensureDirectory(dirname(report), 0o700)
        const logFile = join(directory, files.log);
        await mkdir(dirname(join(directory, files.report)), { recursive: true, mode: 0o700 });
        await mkdir(dirname(logFile), { recursive: true, mode: 0o700 });
        const pid = spawn([client, ...verb], { environment: { ...variables, FY_HOME: options.home }, logFile });
        return { kind: 'started', pid };
      } catch (error) {
        return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
      }
    };
    const port: UpdateHostPort = {
      release: options.release,
      compiled,
      // Today's rule (`update.ts`): checks run only for a compiled build, and the switch turns them off.
      checks: compiled && environment[UPDATE_CHECK_SWITCH] !== 'off',
      executable: async () => ({
        ...facts,
        ...(options.process === undefined ? unitOf(serviceOfCgroup((await smallFile('/proc/self/cgroup')) ?? '')) : {}),
        resolvedExecPath: await resolveLink(facts.execPath).catch(() => facts.execPath),
      }),
      launchUpdate: async target => {
        if (!RELEASE.test(target)) return { kind: 'failed', reason: `${target} is not a release number` };
        return plain(await launch([...UPDATE_LAUNCH_VERB, '--to', target, '--report', join(directory, files.report)]));
      },
      launchPreview: async () => {
        const started = await launch(
          [...UPDATE_LAUNCH_VERB, '--report', join(directory, files.report)],
          previewUpdateEnvironment(environment),
        );
        if (started.kind === 'failed') return started;
        const run = {
          pid: started.pid,
          start: (await startTimeOf(started.pid)) ?? 'gone',
          at: new Date().toISOString(),
        };
        await writeFile(runFile, JSON.stringify(run), { mode: 0o600 });
        return { kind: 'started' };
      },
      previewRun: async (): Promise<PreviewRun | undefined> => {
        const text = await smallFile(runFile);
        if (text === undefined) return undefined;
        const run = PreviewRunSchema.safeParse(parsed(text)).data;
        return run === undefined ? undefined : { at: run.at, alive: (await startTimeOf(run.pid)) === run.start };
      },
      homeCopies: async () => await copies.read(),
      deleteOlderCopies: async stamps => await copies.deleteOlder(stamps),
      launchRestart: async () => plain(await launch(RESTART_LAUNCH_VERB)),
    };
    return Object.freeze(port);
  };
}

const unitOf = (unit: string | undefined): { readonly unit?: string } => (unit === undefined ? {} : { unit });

/** The two launches whose outcome is only that they started. */
const plain = (outcome: UpdateLaunchOutcome): UpdateLaunchOutcome =>
  outcome.kind === 'started' ? { kind: 'started' } : outcome;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What a plugin without `permissions.updateHost` (or a host without the adapter) holds: facts refuse, launches fail. */
export function undeclaredUpdateHost(
  plugin: string,
  release: string,
  why = `${plugin} did not declare permissions.updateHost.`,
): UpdateHostPort {
  return Object.freeze({
    release,
    compiled: false,
    checks: false,
    executable: async () => {
      throw new Error(why);
    },
    launchUpdate: async () => ({ kind: 'failed' as const, reason: why }),
    launchPreview: async () => ({ kind: 'failed' as const, reason: why }),
    previewRun: async () => undefined,
    homeCopies: async () => {
      throw new Error(why);
    },
    deleteOlderCopies: async () => {
      throw new Error(why);
    },
    launchRestart: async () => ({ kind: 'failed' as const, reason: why }),
  });
}
