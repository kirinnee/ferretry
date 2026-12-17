import type { StatePort } from '@ferretry/kernel/contract';
import { type ApprovedPlugin, PLUGIN_APPROVED } from '../../contract/index.ts';
import type { ApprovalRecord } from '../lib/ports.ts';

/** The approved hash per plugin, in this plugin's own `0600` state file. A damaged file reads as nothing approved. */
export class StateApprovalRecord implements ApprovalRecord {
  constructor(private readonly state: StatePort) {}

  async all(): Promise<Readonly<Record<string, ApprovedPlugin>>> {
    const read = await this.state.read(PLUGIN_APPROVED);
    return read.ok ? (read.value?.plugins ?? {}) : {};
  }

  async set(id: string, approved: ApprovedPlugin): Promise<void> {
    const written = await this.state.update(PLUGIN_APPROVED, current => ({
      plugins: { ...(current?.plugins ?? {}), [id]: approved },
    }));
    if (!written.ok) throw new Error(`the approval record could not be written: ${written.error.sentence}`);
  }

  async delete(id: string): Promise<void> {
    const written = await this.state.update(PLUGIN_APPROVED, current => {
      const { [id]: _removed, ...rest } = current?.plugins ?? {};
      return { plugins: rest };
    });
    if (!written.ok) throw new Error(`the approval record could not be written: ${written.error.sentence}`);
  }
}
