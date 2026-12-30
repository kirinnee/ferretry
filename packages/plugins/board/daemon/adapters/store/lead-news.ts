import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { LeadNewsFile, NewsLine } from '../../../contract/index.ts';

/** The most lines kept: each is in its task's story too, so the oldest may go. */
const KEPT = 200;

/**
 * The lines that wait for a lead's next message (`state/board/lead-news.json`). The caller writes one at a time. A damaged file reads as no line and is
 * never written over: the kernel says that it is damaged, and each line stands in its task's story.
 */
export class LeadNewsStore {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, LeadNewsFile>,
  ) {}

  async lines(): Promise<readonly NewsLine[]> {
    const read = await this.state.read(this.file);
    return (read.ok ? read.value : undefined)?.lines ?? [];
  }

  async keep(lines: readonly NewsLine[]): Promise<void> {
    await this.state.update(this.file, () => ({ format: 1, lines: lines.slice(-KEPT) }));
  }
}
