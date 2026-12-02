import { installPinnedArchive } from '@ferretry/core-ferrets/contract';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';
import { nodeMember, nodeReleaseFor, type NodeRelease } from './release.ts';

/** Where the pinned Node and the pinned dsh install are (or would be) under this plugin's own `downloads` root. */
export const NODE_PATH = `dsh/node-${DSH_NODE_VERSION}/node`;
export const DSH_PREFIX = `dsh/${DSH_VERSION}`;
export const ENTRY_PATH = `${DSH_PREFIX}/node_modules/@deepseek-ai/dsh/lib/bin.js`;

/** The pinned installs this plugin made, each only when its file is really there; `undefined` for one that is not. */
export async function installedPaths(
  kernel: Pick<KernelPorts, 'roots'>,
): Promise<{ readonly node?: string; readonly entry?: string }> {
  const root = kernel.roots.root('downloads');
  const found = async (relative: string): Promise<FencedPath | undefined> => {
    const at = root.resolve(relative);
    return at.ok && (await root.lstat(at.value))?.kind === 'file' ? at.value : undefined;
  };
  const [node, entry] = await Promise.all([found(NODE_PATH), found(ENTRY_PATH)]);
  return { ...(node === undefined ? {} : { node }), ...(entry === undefined ? {} : { entry }) };
}

export type InstallOutcome =
  | { readonly installed: true; readonly node: string; readonly entry: string }
  | { readonly installed: false; readonly sentence: string };

const refused = (sentence: string): InstallOutcome => ({ installed: false, sentence });

/**
 * Installs the pinned Node (through the shared pinned-archive install: size and SHA-256 checked before anything is unpacked, one
 * member, one atomic publish) and then the exact dsh release with the host's `npm`, scripts off. Nothing here signs in to
 * anything, and a plain sentence says what was missing when it cannot finish.
 */
export async function installDsh(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pick: (uname: string) => NodeRelease | undefined = nodeReleaseFor,
): Promise<InstallOutcome> {
  const machine = await kernel.spawn
    .run('uname', ['-sm'], { sealed: true, timeout: seconds(5) })
    .catch(() => undefined);
  const release = machine?.exitCode === 0 ? pick(machine.stdout) : undefined;
  if (release === undefined)
    return refused(
      'Ferretry has no pinned Node release for this machine; install Node 24.23 and dsh yourself and set their paths.',
    );
  const root = kernel.roots.root('downloads');
  const node = root.resolve(NODE_PATH);
  const prefix = root.resolve(DSH_PREFIX);
  if (!node.ok || !prefix.ok) return refused('The dsh install folder could not be placed.');
  const unpacked = await installPinnedArchive(kernel, {
    label: `Node ${DSH_NODE_VERSION}`,
    pin: release,
    member: nodeMember(release),
    destination: node.value,
  });
  if (!unpacked.installed) return unpacked;
  await root.makeDirectory(prefix.value, { mode: 0o700 });
  const npm = await kernel.spawn
    .run(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--no-update-notifier',
        '--loglevel=error',
        '--cache',
        `${prefix.value}/.npm-cache`,
        '--prefix',
        prefix.value,
        `@deepseek-ai/dsh@${DSH_VERSION}`,
      ],
      { sealed: true, cwd: prefix.value, timeout: seconds(300) },
    )
    .catch(() => undefined);
  if (npm === undefined)
    return refused('npm is needed to install dsh and was not found; install Node and npm, then try again.');
  if (npm.exitCode !== 0) return refused(`npm could not install dsh ${DSH_VERSION}.`);
  const placed = await installedPaths(kernel);
  return placed.node === undefined || placed.entry === undefined
    ? refused(`dsh ${DSH_VERSION} could not be unpacked.`)
    : { installed: true, node: placed.node, entry: placed.entry };
}
