import type { FencedPath, RootsPort } from '@ferretry/kernel/contract';
import type { ToolWrapper } from '../lib/shims.ts';
import { wrapperText } from '../lib/shims.ts';

/**
 * Where a project's wrappers live: `agent-homes/tools/shims/<project id>`, a `0700` folder this plugin alone writes, one per
 * project so a ferret only finds the wrappers of ITS project's tools. Written again at every launch: an edited wrapper is
 * repaired and a wrapper of a tool no longer installed is removed.
 */
export class RootShimFolders {
  constructor(private readonly roots: Pick<RootsPort, 'root'>) {}

  /** Publishes exactly `wrappers` and answers the folder to put first on a pane's `PATH`. */
  async publish(project: string, wrappers: readonly ToolWrapper[]): Promise<string> {
    const root = this.roots.root('agent-homes', { subfolder: `tools/shims/${project}` });
    const at = (name: string): FencedPath => {
      const found = root.resolve(name);
      if (!found.ok) throw new Error(`the wrapper folder cannot be used (${found.error})`);
      return found.value;
    };
    const folder = at('.');
    await root.makeDirectory(folder, { mode: 0o700 });
    const names = new Set(wrappers.map(wrapper => wrapper.name));
    for (const entry of await root.list(folder)) if (!names.has(entry)) await root.remove(at(entry));
    for (const wrapper of wrappers)
      await root.publish(at(wrapper.name), new TextEncoder().encode(wrapperText(wrapper)), { mode: 0o755 });
    return folder.replace(/\/\.?$/u, '');
  }
}
