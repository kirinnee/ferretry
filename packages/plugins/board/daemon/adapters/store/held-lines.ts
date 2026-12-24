import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { HeldLine, HeldLinesFile } from '../../../contract/index.ts';
import type { BoardDiagnostics } from '../../lib/board/index.ts';

const NONE: HeldLinesFile = { format: 1, lines: [] };
/** The most lines kept: each is on its task as a note too, so the oldest may go. */
const KEPT = 200;

/** The lines that wait for a stopped ferret (`state/board/held-lines.json`). The caller writes one at a time. */
export class HeldLines {
  constructor(
    private readonly state: StatePort,
    private readonly file: StateFileDef<string, HeldLinesFile>,
    private readonly diagnostics: BoardDiagnostics,
  ) {}

  private async read(): Promise<HeldLinesFile> {
    const read = await this.state.read(this.file);
    if (!read.ok)
      this.diagnostics.warn('the lines that wait for a stopped ferret are damaged; each is a note on its task');
    return (read.ok ? read.value : undefined) ?? NONE;
  }

  async lines(): Promise<readonly HeldLine[]> {
    return (await this.read()).lines;
  }

  /** Keeps this line as the only one of its task, or none. */
  async keep(task: HeldLine['task'], line: HeldLine | undefined): Promise<void> {
    const now = await this.read();
    const others = now.lines.filter(each => each.task !== task);
    if (line === undefined && others.length === now.lines.length) return;
    await this.state.write(this.file, {
      ...now,
      lines: [...others, ...(line === undefined ? [] : [line])].slice(-KEPT),
    });
  }

  async devicesKnown(): Promise<boolean> {
    return (await this.read()).devicesKnown === true;
  }

  async knowDevices(known: boolean): Promise<void> {
    const now = await this.read();
    if ((now.devicesKnown ?? false) !== known) await this.state.write(this.file, { ...now, devicesKnown: known });
  }
}
