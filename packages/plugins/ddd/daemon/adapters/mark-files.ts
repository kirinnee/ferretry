import type { Log, StatePort } from '@ferretry/kernel/contract';
import { type Mark, MARKS } from '../../contract/index.ts';
import type { MarkStore } from '../lib/mark-book.ts';

/** Each mark in a file of its own (`state/ddd/marks/F12.json`). */
export class MarkFiles implements MarkStore {
  constructor(
    private readonly state: Pick<StatePort, 'list' | 'read' | 'write' | 'remove'>,
    private readonly log: Pick<Log, 'warn'>,
  ) {}

  async all(): Promise<ReadonlyMap<string, Mark>> {
    const marks = new Map<string, Mark>();
    for (const id of await this.state.list(MARKS)) {
      const read = await this.state.read(MARKS, id);
      if (!read.ok) this.log.warn('a mark cannot be read, so its thing shows no context', { id });
      else if (read.value !== undefined) marks.set(id, read.value);
    }
    return marks;
  }

  async write(id: string, { contexts, crossings, topic }: Mark): Promise<void> {
    await this.state.write(MARKS, { format: 1, contexts, crossings, ...(topic === undefined ? {} : { topic }) }, id);
  }

  async remove(id: string): Promise<void> {
    await this.state.remove(MARKS, id);
  }
}
