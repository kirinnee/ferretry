import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuildHash } from '../../../contract/bus/index.ts';
import { PRODUCT_BINARIES } from '../../binaries.ts';
import type { HostedAdapters } from '../lib/mount.ts';
import { scopePlanner } from './scope.ts';
import { nodeHostedSpawn } from './spawn.ts';

/** The harness homes a transcript may live in on a machine: the user's own (shared in place) and one per runtime under the state home's fleet folder. */
export const harnessTranscriptRoots = (userHome: string, stateHome: string): readonly string[] => [
  join(userHome, '.claude'),
  join(userHome, '.codex'),
  join(stateHome, 'fleet', 'homes'),
];

/** The hash a daemon and its hosts both echo for one release: a name for the release, never of its bytes (the bytes are proved separately). */
export function releaseBuild(release: string | undefined): BuildHash {
  return createHash('sha256')
    .update(release ?? 'source')
    .digest('hex') as BuildHash;
}

/**
 * What the daemon runs a hosted process with, from the facts of THIS process: its own executable (or `bun` and its entry
 * file from source), its binary name for the slice, and the sealed environment the daemon gives every child. The build both
 * ends echo is a name for this release (the independent proof of the executable is `nodeHostedSpawn`'s own check).
 */
export function realHostedAdapters(options: {
  readonly release: string | undefined;
  readonly environment: Readonly<Record<string, string>>;
  /** The harness homes the Tail host may read transcripts from. */
  readonly transcriptRoots: readonly string[];
}): HostedAdapters {
  const compiled = Bun.main.startsWith('/$bunfs/');
  return {
    spawn: nodeHostedSpawn(),
    planner: (kind, environment) =>
      scopePlanner({
        kind,
        product: PRODUCT_BINARIES.daemon,
        platform: process.platform,
        // The program to start before the kind's word: this binary, or `bun` and its entry file from source.
        executable: compiled ? [process.execPath] : [process.execPath, Bun.main],
        environment: { ...options.environment, ...environment },
      }),
    transcriptRoots: options.transcriptRoots,
    build: releaseBuild(options.release),
    makeFolder: async path => {
      await mkdir(path, { recursive: true, mode: 0o700 });
    },
  };
}
