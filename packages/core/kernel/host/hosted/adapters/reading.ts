import type { HostedReading } from '../../../contract/bus/index.ts';
import { TREE_GIT_READS, type SpawnPort } from '../../../contract/index.ts';
import { platformRootPinner } from '../../adapters/pinned/index.ts';
import { nodeFs } from '../../adapters/node-fs.ts';
import { bunSpawn, toolEnvironment } from '../../adapters/process.ts';
import { DEFAULT_RECHECK_MS } from '../../fence-index.ts';
import { PermissionError, restrictSpawn } from '../../permissions.ts';
import { PinRegistry } from '../../pins.ts';
import { rootsPortFor } from '../../roots.ts';
import { noWorkFolders, type ReadingPlaces } from '../lib/reading.ts';

/** Only a child that runs inside a folder this process holds open: a path is a name that can come to mean another folder. */
function heldOnly(spawn: SpawnPort): Pick<SpawnPort, 'run' | 'runBytes'> {
  const check = (options: Parameters<SpawnPort['run']>[2]): void => {
    if (options?.cwd === undefined || typeof options.cwd === 'string')
      throw new PermissionError('a hosted process runs a program only in a folder it holds open');
  };
  return {
    run: async (program, args, options) => {
      check(options);
      return await spawn.run(program, args, options);
    },
    runBytes: async (program, args, options) => {
      check(options);
      return await spawn.runBytes(program, args, options);
    },
  };
}

/**
 * The reading half of the kernel's ports, composed INSIDE a hosted process from the daemon's own code: the same root with
 * the same fence and the same private places, held folders that are read-only, and Git with the file list's fixed questions,
 * the daemon's own switches and the same closed environment (`toolEnvironment`). There is no write pin, no other program, no
 * other root and no network.
 */
export function readingPorts(
  places: ReadingPlaces,
  environment: Readonly<Record<string, string | undefined>>,
): HostedReading {
  const pins = new PinRegistry(() => platformRootPinner());
  const base = { PATH: environment.PATH ?? '/usr/bin:/bin', HOME: environment.HOME ?? places.ownerHome };
  return {
    roots: rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      {
        home: places.home,
        plugin: places.plugin,
        worktrees: places.worktrees,
        ...(places.scratch === undefined ? {} : { scratch: places.scratch }),
      },
      ['imports'],
      noWorkFolders,
      {
        pins,
        privateFiles: places.privateFiles,
        privateRecheckMs: DEFAULT_RECHECK_MS,
        ownerHome: () => places.ownerHome,
      },
    ),
    home: () => places.ownerHome,
    spawn: heldOnly(
      restrictSpawn(
        places.plugin,
        ['git'],
        bunSpawn(base, undefined, toolEnvironment(environment)),
        undefined,
        pins,
        undefined,
        TREE_GIT_READS,
      ),
    ),
  };
}
