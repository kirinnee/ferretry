import type { KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { DSH_VERSION } from '../../contract/index.ts';
import { versionArgv } from './argv.ts';
import { DSH_TELEMETRY_ENV, isolatedEnvironment } from './environment.ts';

/** The Node release dsh runs on (see `DSH_NODE_VERSION`): `v24.23.x` only, since a different Node crashes dsh at boot. */
export const NODE_VERSION = /^v24\.23\.\d+$/u;

/**
 * Whether this Node and this dsh entry are the ones Ferretry runs: the Node reports `v24.23.x` and the entry reports exactly the
 * pinned dsh release. Both run with the private probe home and telemetry off. A path that no longer exists makes the spawn throw
 * (ENOENT): that is "not installed", not a failure.
 */
export async function runsPinnedDsh(
  kernel: Pick<KernelPorts, 'roots' | 'spawn'>,
  node: string,
  entry: string,
): Promise<boolean> {
  const root = kernel.roots.root('agent-homes');
  const at = root.resolve('probe');
  if (!at.ok) return false;
  await root.ensurePrivateDirectory(at.value);
  const env = { ...isolatedEnvironment(at.value), ...DSH_TELEMETRY_ENV };
  const runtime = await kernel.spawn
    .run(node, ['--version'], { env, cwd: at.value, sealed: true, timeout: seconds(5) })
    .catch(() => undefined);
  if (runtime === undefined || runtime.exitCode !== 0 || !NODE_VERSION.test(runtime.stdout.trim())) return false;
  const printed = await kernel.spawn
    .run(node, versionArgv(entry), { env, cwd: at.value, sealed: true, timeout: seconds(20) })
    .catch(() => undefined);
  // Pinned exactly: a developer preview's ACP surface may change between builds, so only the release this plugin was built for runs.
  return printed?.exitCode === 0 && printed.stdout.trim() === DSH_VERSION;
}
