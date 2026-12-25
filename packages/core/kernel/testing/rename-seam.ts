import { type HostFs, nodeFs } from '../host/adapters/node-fs.ts';
import { loadProcessBracket } from '../host/adapters/pinned/descriptor-bracket.ts';
import { type DescriptorCalls, loadDescriptorCalls } from '../host/adapters/pinned/descriptor-calls.ts';

/**
 * The real disk with `before` called ahead of every rename, whichever way the host makes it: by path (`rename`), or by the C
 * library's `renameat` between two held folders, the only way on macOS. A row that makes a rename fail must reach both, or it proves
 * nothing on the other system. `before` gets the new name's leaf; it throws to refuse the rename. With `descriptorCallsOnly` no path
 * reaches a held folder, so the second way runs on Linux too, with the bracket a folder's removal goes through there, as on macOS.
 */
export function renameSeamFs(before: (leaf: string) => void, descriptorCallsOnly = false): HostFs {
  const descriptorCalls = (): DescriptorCalls => {
    const real = loadDescriptorCalls();
    return {
      ...real,
      renameat: (from, fromName, to, toName) => {
        before(toName);
        real.renameat(from, fromName, to, toName);
      },
    };
  };
  const fs = nodeFs(() => crypto.randomUUID(), {
    descriptorCalls,
    ...(descriptorCallsOnly ? { descriptorFolder: '/nonexistent-descriptor-folder', bracket: loadProcessBracket } : {}),
  });
  return {
    ...fs,
    rename: async (from, to) => {
      before(to.slice(to.lastIndexOf('/') + 1));
      await fs.rename(from, to);
    },
  };
}
