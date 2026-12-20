import type { FencedPath, RootsPort, StatePort } from '@ferretry/kernel/contract';
import {
  type AskedUpdatesFile,
  type KeptBuildsFile,
  TOOLS_APPROVALS_STATE,
  TOOLS_BUILDS_STATE,
  type ToolRequestApproval,
} from '../../contract/index.ts';
import type { ApprovalStore, BuildFolders, KeptStore } from '../lib/ports.ts';

/** The most asked updates remembered: an answered one is never read again, so the oldest simply go. */
const MAX_APPROVALS = 200;

export class StateKeptBuilds implements KeptStore {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write'>) {}

  async read(): Promise<KeptBuildsFile['builds']> {
    const read = await this.state.read(TOOLS_BUILDS_STATE);
    return read.ok ? ((read.value as KeptBuildsFile | undefined)?.builds ?? []) : [];
  }

  async write(builds: KeptBuildsFile['builds']): Promise<void> {
    await this.state.write(TOOLS_BUILDS_STATE, { format: 1, builds });
  }
}

export class StateApprovals implements ApprovalStore {
  constructor(private readonly state: Pick<StatePort, 'read' | 'update'>) {}

  async get(key: string): Promise<ToolRequestApproval | undefined> {
    const read = await this.state.read(TOOLS_APPROVALS_STATE);
    const file = read.ok ? (read.value as AskedUpdatesFile | undefined) : undefined;
    return file?.asks.find(ask => ask.key === key)?.approval;
  }

  async put(key: string, approval: ToolRequestApproval): Promise<void> {
    await this.state.update<AskedUpdatesFile>(TOOLS_APPROVALS_STATE, current => {
      const held = current?.asks ?? [];
      return { format: 1, asks: [...held.filter(ask => ask.key !== key), { key, approval }].slice(-MAX_APPROVALS) };
    });
  }
}

/** `agent-homes/tools/builds/<key>/out`: one folder per built program, its link a Nix GC root. */
export class RootBuildFolders implements BuildFolders {
  constructor(private readonly roots: Pick<RootsPort, 'root'>) {}

  async link(key: string): Promise<string> {
    const { root, at } = this.#root();
    await root.makeDirectory(at(key), { mode: 0o700 });
    return `${at(key)}/out`;
  }

  async list(): Promise<readonly string[]> {
    const { root, at } = this.#root();
    await root.makeDirectory(at('.'), { mode: 0o700 });
    return await root.list(at('.'));
  }

  async drop(key: string): Promise<void> {
    const { root, at } = this.#root();
    // The folder is named, never the link inside it: removing it unlinks the link and follows nothing.
    await root.remove(at(key));
  }

  #root() {
    const root = this.roots.root('agent-homes', { subfolder: 'tools/builds' });
    const at = (name: string): FencedPath => {
      const found = root.resolve(name);
      if (!found.ok) throw new Error(`the folder of built tools cannot be used (${found.error})`);
      return found.value;
    };
    return { root, at };
  }
}
