import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { BuildHash } from '../../../contract/bus/index.ts';
import { PRODUCT_BINARIES } from '../../binaries.ts';
import { nodeFs } from '../../adapters/node-fs.ts';
import { internalRootRelative, pluginStateFolder } from '../../roots.ts';
import { sizedKind } from '../lib/kinds.ts';
import type { HostedAdapters } from '../lib/mount.ts';
import { scopePlanner } from './scope.ts';
import { nodeHostedSpawn } from './spawn.ts';

const agentHomes = (stateHome: string, plugins: readonly string[]): readonly string[] =>
  plugins.flatMap(plugin => {
    const below = internalRootRelative(plugin, 'agent-homes');
    return below === undefined ? [] : [join(stateHome, below)];
  });

/**
 * The harness homes a transcript may live in on a machine: the user's own (shared in place), one per runtime under the state
 * home's fleet folder, and the private homes of the harnesses that keep one per ferret in their own plugin's `agent-homes`
 * (Copilot and Kiro; the one place that fact is named is `internalRootRelative`), and the one folder where the ACP runner keeps its
 * append-only record files (`transcripts`, which the plugin's state file marks as followed); its pending turns, children and
 * sequence files sit beside it and are not read.
 */
export const harnessTranscriptRoots = (userHome: string, stateHome: string): readonly string[] => [
  join(userHome, '.claude'),
  join(userHome, '.codex'),
  join(stateHome, 'fleet', 'homes'),
  ...agentHomes(stateHome, ['copilot', 'kiro', 'opencode']),
  join(pluginStateFolder(stateHome, 'acp'), 'transcripts'),
];

/** One plugin's pooled conversations (the one folder of its pool that holds them) and its private homes. */
const pooledHomes = (stateHome: string, plugin: string, conversations: string): readonly string[] => [
  join(pluginStateFolder(stateHome, plugin), 'history-pool', conversations),
  ...agentHomes(stateHome, [plugin]),
];

/**
 * What THIS daemon's own Tail host may read: the homes above, and where its own Claude Code and Codex ferrets write. Those two keep
 * every ferret's conversations in ONE history pool of their plugin (`state/<plugin>/history-pool`), which each private home only
 * LINKS to, and a link is never followed here: so the pool's conversation folders are named, and nothing else of the pool (pasted
 * text, shell snapshots, the harness's own database). A home that could not be pooled keeps its own folder and is read there.
 * NOT for a linked host: a daemon on another machine drives that one, and this machine's own ferrets are none of its business.
 */
export const ownTranscriptRoots = (userHome: string, stateHome: string): readonly string[] => [
  ...harnessTranscriptRoots(userHome, stateHome),
  ...pooledHomes(stateHome, 'claude-code', 'projects'),
  ...pooledHomes(stateHome, 'codex', 'sessions'),
];

/** The hash a daemon and its hosts both echo for one release: a name for the release, never of its bytes (the bytes are proved separately). */
export function releaseBuild(release: string | undefined): BuildHash {
  return createHash('sha256')
    .update(release ?? 'source')
    .digest('hex') as BuildHash;
}

/**
 * The folder a hosted process keeps its state in, made THROUGH its held parent (`openChild`: `mkdir` and `O_NOFOLLOW` by
 * descriptor, never a path a link could redirect) and proven private: a parent or a folder that is not this user's and `0700`,
 * or a link, is refused by sentence and never chmodded, so nothing is narrowed or used behind the owner's back. The state home
 * above it is made private if it is missing, as the daemon makes it at boot.
 */
export async function makePrivateFolder(path: string): Promise<void> {
  const uid = process.getuid?.();
  const parentPath = dirname(path);
  await mkdir(parentPath, { recursive: true, mode: 0o700 });
  const disk = nodeFs(randomUUID);
  const parent = await disk.openDirectory(parentPath);
  try {
    const private0700 = (identity: { readonly owner: number; readonly mode: number }): boolean =>
      uid !== undefined && identity.owner === uid && (identity.mode & 0o7777) === 0o700;
    if (!private0700(parent.identity))
      throw new Error(
        `${parentPath} is not a private folder (owned by this user, mode 0700), so the Tail host's state is not made in it`,
      );
    const made = await parent.openChild(basename(path), { mode: 0o700 });
    try {
      if (!private0700(made.folder.identity))
        throw new Error(
          `${path} is not a private folder (owned by this user, mode 0700), so the Tail host will not use it`,
        );
      if (made.created) await parent.sync();
    } finally {
      await made.folder.close();
    }
  } finally {
    await parent.close();
  }
}

/**
 * What a launch from SOURCE runs: `bun` on its own entry file with no `.env` and no `bunfig.toml` of the working directory
 * read (a cwd `.env` would rewrite the process's environment, a cwd `bunfig` preload would run that directory's code inside
 * it): the same two things the release build turns off (`autoloadDotenv`, `autoloadBunfig`).
 */
const SOURCE_LAUNCH_FLAGS = ['--no-env-file', '--config=/dev/null'] as const;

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
  /** The names a `git` child is given (`toolEnvironment`). */
  readonly tools?: Readonly<Record<string, string>>;
}): HostedAdapters {
  const compiled = Bun.main.startsWith('/$bunfs/');
  return {
    spawn: nodeHostedSpawn(),
    planner: (kind, environment) =>
      scopePlanner({
        kind: sizedKind(kind, totalmem()),
        product: PRODUCT_BINARIES.daemon,
        platform: process.platform,
        // The program to start before the kind's word: this binary, or `bun` and its entry file from source.
        executable: compiled ? [process.execPath] : [process.execPath, ...SOURCE_LAUNCH_FLAGS, Bun.main],
        environment: { ...options.environment, ...environment },
      }),
    transcriptRoots: options.transcriptRoots,
    ...(options.tools === undefined ? {} : { tools: options.tools }),
    build: releaseBuild(options.release),
    makeFolder: makePrivateFolder,
  };
}
