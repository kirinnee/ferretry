import type { StatePort } from '@ferretry/kernel/contract';
import {
  type ApprovedFile,
  type ApprovedPlugin,
  PLUGIN_APPROVED,
  REJECTED_PER_PLUGIN,
  type RunningPlugin,
} from '../../contract/index.ts';
import type { ApprovalRecord, BuiltHashes } from '../lib/ports.ts';

const EMPTY: ApprovedFile = { plugins: {}, rejected: {} };

/**
 * The approved hash per plugin, and the hashes the owner said no to, in this plugin's own `0600` state file. A damaged
 * file reads as nothing approved and nothing rejected: the owner is asked again, and nothing runs.
 */
export class StateApprovalRecord implements ApprovalRecord {
  constructor(private readonly state: StatePort) {}

  async #read(): Promise<ApprovedFile> {
    const read = await this.state.read(PLUGIN_APPROVED);
    return read.ok ? (read.value ?? EMPTY) : EMPTY;
  }

  async #write(change: (current: ApprovedFile) => ApprovedFile): Promise<void> {
    const written = await this.state.update(PLUGIN_APPROVED, current => change(current ?? EMPTY));
    if (!written.ok) throw new Error(`the approval record could not be written: ${written.error.sentence}`);
  }

  async all(): Promise<Readonly<Record<string, ApprovedPlugin>>> {
    return (await this.#read()).plugins;
  }

  async set(id: string, approved: Omit<ApprovedPlugin, 'running'>): Promise<void> {
    await this.#write(current => {
      const running = current.plugins[id]?.running;
      return {
        ...current,
        plugins: { ...current.plugins, [id]: { ...approved, ...(running === undefined ? {} : { running }) } },
      };
    });
  }

  async markBuilt(id: string, hash: string, built: BuiltHashes): Promise<void> {
    await this.#write(current => {
      const known = current.plugins[id];
      if (known === undefined || known.hash !== hash) return current;
      return { ...current, plugins: { ...current.plugins, [id]: { ...known, ...built } } };
    });
  }

  async markRunning(id: string, running: RunningPlugin): Promise<void> {
    await this.#write(current => {
      const known = current.plugins[id];
      if (known === undefined) return current;
      return { ...current, plugins: { ...current.plugins, [id]: { ...known, running } } };
    });
  }

  async delete(id: string): Promise<void> {
    await this.#write(current => {
      const { [id]: _plugin, ...plugins } = current.plugins;
      const { [id]: _rejected, ...rejected } = current.rejected;
      return { plugins, rejected };
    });
  }

  async rejected(): Promise<Readonly<Record<string, readonly string[]>>> {
    return (await this.#read()).rejected;
  }

  async reject(id: string, hash: string): Promise<void> {
    await this.#write(current => ({
      ...current,
      rejected: {
        ...current.rejected,
        [id]: [...(current.rejected[id] ?? []).filter(known => known !== hash), hash].slice(-REJECTED_PER_PLUGIN),
      },
    }));
  }

  async forgetRejected(id: string): Promise<void> {
    await this.#write(current => {
      const { [id]: _rejected, ...rejected } = current.rejected;
      return { ...current, rejected };
    });
  }
}
