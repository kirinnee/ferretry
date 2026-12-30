/**
 * A fleet world for the provisioner's tests: the kernel's REAL roots (`fleet`, `harness-home`) over a temp directory,
 * so a plugin test hears the refusals production gives. Tests are exempt from `banned-globals`; nothing here reads a
 * real home, and every directory is one this test made.
 *
 *   <parent>/fy-home/fleet      the fleet folder (the `fleet` root)
 *   <parent>/person/.claude     a person's own Claude home (a `harness-home` source)
 *   <parent>/person/.codex      a person's own Codex home
 */
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RootsPort } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { applyClaimFor } from '../../../daemon/adapters/apply-claim.ts';
import { credentialMounts, FleetDisk, sourceMounts } from '../../../daemon/adapters/fleet-disk.ts';
import { FileFleetProvisioner } from '../../../daemon/adapters/file-provisioner.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import type { KitOnePair } from '../../../contract/index.ts';
import type { HarnessKind } from '../../../daemon/lib/manifest.ts';
import type { OpenWindows } from '../../../daemon/lib/service/windows.ts';
import type { ApplyLock, SharedHistoryPooling } from '../../../daemon/adapters/ports.ts';

export interface FleetWorld {
  readonly parent: string;
  readonly home: string;
  readonly fleet: string;
  readonly person: string;
  readonly roots: RootsPort;
  readonly disk: FleetDisk;
  /** The claim for the fleet, on a manual clock that never really waits. */
  readonly claimFor: (manifestPath: string, waitMs?: number, run?: string) => ApplyLock;
  /** What every claim of this world said when it took over a dead run's claim. */
  readonly reaped: string[];
  provisioner(options?: {
    readonly sharedHistory?: SharedHistoryPooling;
    readonly publishing?: <T>(mutate: () => Promise<T>) => Promise<T>;
    readonly disk?: FleetDisk;
    readonly say?: (sentence: string) => void;
    readonly now?: () => Date;
    readonly onePair?: (harness: HarnessKind) => KitOnePair | undefined;
    readonly windows?: Pick<OpenWindows, 'look'>;
  }): FileFleetProvisioner;
  cleanup(): Promise<void>;
}

const made: FleetWorld[] = [];

/** Removes every world a test made. Call from `afterEach`. */
export async function cleanupWorlds(): Promise<void> {
  for (const world of made.splice(0)) await world.cleanup();
}

export async function fleetWorld(): Promise<FleetWorld> {
  // realpath: macOS hands out /var/… for /private/var/…, and a folder compared by path must be canonical.
  const parent = await realpath(await mkdtemp(join(scratchBase(), 'fy-fleet-world-')));
  const home = join(parent, 'fy-home');
  const person = join(parent, 'person');
  await mkdir(join(home, 'fleet'), { recursive: true });
  await mkdir(join(person, '.claude'), { recursive: true });
  await mkdir(join(person, '.codex'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'runtimes', worktrees: join(parent, 'worktrees') },
    ['fleet', 'harness-home'],
    () => undefined,
    { harnessFiles: ['.claude.json'], setMode: true },
  );
  const fleetRoot = roots.root('fleet');
  const base = fleetRoot.resolve('.');
  if (!base.ok) throw new Error('the fleet root did not open');
  const fleet = base.value.endsWith('/.') ? base.value.slice(0, -2) : base.value;
  const disk = new FleetDisk({
    fleet: fleetRoot,
    directory: fleet,
    sources: sourceMounts(roots, fleet, [join(person, '.claude'), join(person, '.codex')]),
    credentials: credentialMounts(roots, fleet),
  });
  let clock = 0;
  const reaped: string[] = [];
  const claimFor = (manifestPath: string, waitMs = 50, run?: string): ApplyLock =>
    applyClaimFor(disk, manifestPath, {
      ...(run === undefined ? {} : { run }),
      graceMs: 0,
      reaped: sentence => reaped.push(sentence),
      now: () => clock,
      sleep: async ms => {
        clock += ms;
      },
      waitMs,
      pollMs: 10,
    });
  const world: FleetWorld = {
    parent,
    home,
    fleet,
    person,
    roots,
    disk,
    claimFor,
    reaped,
    provisioner: options =>
      new FileFleetProvisioner(
        options?.disk ?? disk,
        claimFor,
        options?.sharedHistory,
        options?.publishing,
        options?.say,
        options?.now,
        options?.onePair ?? (harness => REAL_KITS.get(harness as never)?.onePair),
        options?.windows,
      ),
    cleanup: async () => {
      await rm(parent, { recursive: true, force: true });
    },
  };
  made.push(world);
  return world;
}

/**
 * Where a world is made: memory-backed where the host has it (`/dev/shm`), because the provisioner `fsync`s every file
 * and folder it writes and a disk makes a test wait on that for nothing; the temp directory anywhere else, and where
 * `/dev/shm` is mounted `noexec` (GitHub's runners): some worlds launch the wrappers they write.
 */
function scratchBase(): string {
  try {
    const mount = readFileSync('/proc/mounts', 'utf8')
      .split('\n')
      .map(line => line.split(' '))
      .find(([, folder]) => folder === '/dev/shm');
    return mount === undefined || mount[3]?.split(',').includes('noexec') === true ? tmpdir() : '/dev/shm';
  } catch {
    return tmpdir();
  }
}
