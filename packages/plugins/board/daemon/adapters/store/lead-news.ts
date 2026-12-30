import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { LeadNewsFile, NewsLine } from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../../lib/board/index.ts';

/** The most lines kept: each is in its task's story too, so the oldest may go. */
const KEPT = 200;

/** The lines that wait for a lead's next message (`state/board/lead-news.json`). The caller writes one at a time. */
export class LeadNewsStore {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, LeadNewsFile>,
    private readonly diagnostics: BoardDiagnostics,
  ) {}

  async lines(): Promise<readonly NewsLine[]> {
    const read = await this.state.read(this.file);
    if (!read.ok) this.diagnostics.warn('the lines that wait for a lead are damaged; each is in its task’s story');
    return (read.ok ? read.value : undefined)?.lines ?? [];
  }

  async keep(lines: readonly NewsLine[]): Promise<void> {
    // A damaged file stays as it is, for a person to look at.
    if (!(await this.state.read(this.file)).ok) return;
    await this.state.write(this.file, { format: 1, lines: [...lines].slice(-KEPT) });
  }
}
