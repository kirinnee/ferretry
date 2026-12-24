/** Production composition copied from today's bin/program.ts: package managers, verified releases and lifecycle. */
import { realpathSync } from 'node:fs';
import { readlink, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { createInterface } from 'node:readline/promises';
import type { TerminalIo } from '@ferretry/kernel/manifest';
import { DAEMON_RELEASE_KEYS, storePathHops, symlinkHops } from '@ferretry/plugin-updates/contract';
import { resolveDaemonBinaryPath } from '../../lib/daemon/binary.ts';
import { resolveDaemonLayout } from '../../lib/daemon/layout.ts';
import type { IStateHomeClaimPort } from '../../lib/daemon/ports.ts';
import { DirectSupervisor, LaunchdSupervisor, SystemdSupervisor } from '../../lib/daemon/supervisor.ts';
import type { Environment } from '../../lib/credential.ts';
import { daemonRunPath, explicitHome } from '../../lib/home.ts';
import { parseDaemonRun, resolveDaemonUrl } from '../../lib/address.ts';
import { programRoot } from '../../lib/update/branch-follow.ts';
import { UpdateLifecycle } from '../../lib/update/lifecycle.ts';
import type { IDaemonUpdateViewPort } from '../../lib/update/ports.ts';
import { NixProfileSwitch } from '../../lib/update/profile-switch.ts';
import { PlainProgress } from '../../lib/update/progress.ts';
import type { DaemonUpdaterDeps } from '../../lib/update/updater.ts';
import { executable } from '../daemon/executable.ts';
import { ServingSchema } from '../daemon/health.ts';
import { readDaemonRunDocument, readHomePort } from '../daemon/run-file.ts';
import { FileDaemonLifecycleLock } from '../daemon/lifecycle-lock.ts';
import { NixStoreGcRoot } from '../daemon/nix-gc-root.ts';
import { BunDaemonProcess } from '../daemon/process.ts';
import { HostProcessIncarnations } from '../daemon/process-incarnation.ts';
import { privateRuntimeDirectory } from '../daemon/runtime-directory.ts';
import { FileServiceStore } from '../daemon/service-files.ts';
import { serviceRefusal } from '../daemon/state-home-marker.ts';
import { HostInstallFacts } from './install-facts.ts';
import { GitHubLatestRelease } from './latest-release.ts';
import { CommandPackageManagers } from './package-managers.ts';
import { StandaloneRelease } from './standalone-release.ts';
import { verifyIsolatedDaemon } from './isolated-probe.ts';

/** What `GET /v1/health` says of the build: the commit time it was built from. */
const BuildSchema = z.object({ build: z.number().int().nonnegative() }).strip();

export interface UpdateMachineInputs {
  readonly environment: Environment;
  readonly userHome: string;
  readonly home: string;
  readonly product: string;
  readonly clientName: string;
  readonly daemonName: string;
  readonly binaries: readonly string[];
  /** Binaries swapped only where already installed beside the client (see `StandaloneReleaseOptions.alongside`). */
  readonly alongside?: readonly string[];
  readonly io: TerminalIo;
  readonly selfPath: string;
  /** The platform whose service manager is driven; the host's own unless a test names another. */
  readonly platform?: string | undefined;
}

export { executable };

/** Bounded exactly as today's composition: a hung wrapper cannot hang an invocation forever. */
export function versionOf(path: string): string | undefined {
  const result = Bun.spawnSync([path, '--version'], { stdout: 'pipe', stderr: 'ignore', timeout: 5_000 });
  if (result.exitCode !== 0) return undefined;
  return new TextDecoder().decode(result.stdout).trim() || undefined;
}

export function buildUpdateMachine(
  inputs: UpdateMachineInputs,
  updateView: IDaemonUpdateViewPort,
): {
  readonly deps: DaemonUpdaterDeps;
  exitCode(): number;
} {
  const { environment, io, product, clientName, daemonName, userHome } = inputs;
  let code = 0;
  const out = {
    success: (line: string) => io.out(`${line}\n`),
    warn: (line: string) => io.err(`${line}\n`),
    error: (line: string) => io.err(`${line}\n`),
    setExitCode: (value: number) => {
      code = value;
    },
  };
  const prompt = {
    ask: async (question: string): Promise<string> => {
      const terminal = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await terminal.question(`${question} `);
      } finally {
        terminal.close();
      }
    },
  };
  const clock = { now: () => Date.now(), sleep: (ms: number) => Bun.sleep(ms) };
  const processes = new BunDaemonProcess();
  const files = new FileServiceStore();
  const uid = process.getuid?.() ?? 0;
  const layout = resolveDaemonLayout({
    platform: inputs.platform ?? process.platform,
    homeDirectory: userHome,
    stateHome: inputs.home,
    configHome: environment.XDG_CONFIG_HOME,
    stateDirectory: environment.XDG_STATE_HOME,
    runtimeDirectory: privateRuntimeDirectory(environment.XDG_RUNTIME_DIR, uid),
    userId: uid,
    daemonName,
    product,
    searchPath: environment.PATH ?? '',
    locale: environment,
  });
  // Updates only restart an existing format-1 home; the kernel creates new homes itself.
  const claims: Pick<IStateHomeClaimPort, 'claim'> = {
    async claim(home) {
      const refusal = await serviceRefusal(home);
      if (refusal !== undefined) throw new Error(refusal);
    },
  };
  const service =
    layout.manager === 'systemd'
      ? new SystemdSupervisor(layout, processes, files, claims)
      : layout.manager === 'launchd'
        ? new LaunchdSupervisor(layout, processes, files, claims)
        : undefined;
  // Always this home's own listener, as the kernel recorded it. FY_URL may name a forwarded or remote daemon.
  const ownUrl = async (): Promise<string> =>
    resolveDaemonUrl(
      '',
      parseDaemonRun(await readDaemonRunDocument(daemonRunPath(inputs.home))),
      await readHomePort(inputs.home),
      explicitHome(environment, inputs.home, inputs.clientName),
    );
  const ownHealth = async () => {
    try {
      const response = await fetch(`${await ownUrl()}/healthz`, { signal: AbortSignal.timeout(3_000) });
      if (!response.ok) return undefined;
      return ServingSchema.parse(await response.json());
    } catch {
      return undefined;
    }
  };
  const lifecycle = new UpdateLifecycle({
    layout,
    service,
    direct: new DirectSupervisor(layout, processes, files, claims),
    locks: new FileDaemonLifecycleLock(processes, new HostProcessIncarnations(processes), clock),
    nix: new NixStoreGcRoot(processes),
    clock,
    out,
    installed: () => {
      const beside = join(dirname(inputs.selfPath), daemonName);
      const found = executable(beside)
        ? beside
        : (Bun.which(daemonName, { PATH: environment.PATH ?? '' }) ?? undefined);
      const binary = resolveDaemonBinaryPath({ daemonName, pinned: environment.FY_DAEMON_BIN, found, executable });
      return { ...binary, version: versionOf(binary.path) };
    },
    versionOf,
    executable,
    verifyIsolated: (path, version, timeoutMs) =>
      verifyIsolatedDaemon(path, version, timeoutMs, environment.PATH ?? ''),
    health: ownHealth,
    // The program a path resolves into, and the one the serving process runs (Linux only: `/proc/<pid>/exe`).
    program: path => {
      try {
        return programRoot(realpathSync(path));
      } catch {
        return undefined;
      }
    },
    readsPrograms: (inputs.platform ?? process.platform) === 'linux',
    // The chain the launched path leads through, as `fy daemon status` reads it (the same two helpers).
    launched: async path => {
      try {
        const hops = await symlinkHops(path, file => readlink(file).catch(() => undefined));
        return [await realpath(path), ...storePathHops(hops)];
      } catch {
        return [];
      }
    },
    servingProgram: async () => {
      if ((inputs.platform ?? process.platform) !== 'linux') return undefined;
      try {
        const serving = await ownHealth();
        return serving === undefined ? undefined : programRoot(await readlink(`/proc/${String(serving.pid)}/exe`));
      } catch {
        return undefined;
      }
    },
    // `/healthz` does not say it; `GET /v1/health` does (the commit time of the build). Asked only when a branch update needs it.
    build: async () => {
      try {
        const response = await fetch(`${await ownUrl()}/v1/health`, { signal: AbortSignal.timeout(3_000) });
        if (!response.ok) return undefined;
        return BuildSchema.parse(await response.json()).build;
      } catch {
        return undefined;
      }
    },
  });
  const facts = new HostInstallFacts({
    product,
    homeDirectory: userHome,
    platform: inputs.platform ?? process.platform,
  });
  const packages = new CommandPackageManagers((argv, onLine) => processes.runStreaming(argv, onLine), {
    homeDirectory: userHome,
  });
  return {
    deps: {
      home: inputs.home,
      lifecycleForHome: home =>
        buildUpdateMachine({ ...inputs, home, environment: { ...environment, FY_HOME: home } }, updateView).deps
          .lifecycle,
      facts,
      latest: new GitHubLatestRelease(product),
      packages,
      standalone: new StandaloneRelease({
        clientName,
        platform: inputs.platform ?? process.platform,
        arch: process.arch,
        binaries: inputs.binaries,
        ...(inputs.alongside === undefined ? {} : { alongside: inputs.alongside }),
        keys: DAEMON_RELEASE_KEYS,
        run: argv => processes.run(argv),
      }),
      lifecycle,
      updateView,
      switcher: new NixProfileSwitch({
        facts,
        packages,
        lifecycle,
        out,
        prompt,
        interactive: () => io.isTty,
        product,
        clientName,
        daemonName,
        homeDirectory: userHome,
      }),
      reports: {
        writePrivate: async (path, body) => {
          await files.ensureDirectory(dirname(path));
          await files.writePrivate(path, body);
        },
      },
      out,
      prompt,
      interactive: () => io.isTty,
      clock,
      product,
      clientName,
      daemonName,
      progress: new PlainProgress(line => io.err(`${line}\n`)),
    },
    exitCode: () => code,
  };
}
