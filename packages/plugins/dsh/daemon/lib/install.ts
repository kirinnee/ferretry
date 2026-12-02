import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { DSH_NODE_VERSION, DSH_VERSION } from '../../contract/index.ts';

/** Where the pinned Node and the pinned dsh install are (or would be) under this plugin's own `downloads` root. */
export const NODE_PATH = `dsh/node-${DSH_NODE_VERSION}/node`;
export const ENTRY_PATH = `dsh/${DSH_VERSION}/node_modules/@deepseek-ai/dsh/lib/bin.js`;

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
