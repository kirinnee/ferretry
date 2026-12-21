import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import type { BoardFileSchema, BoardProjectId, BoardSwitch } from '../../../contract/index.ts';
import { BoardSwitchUnavailableError } from '../../lib/projects/errors.ts';
import type { BoardSwitchStore } from '../../lib/projects/ports.ts';
import { KeyedSerial, type SerialRun } from '../../lib/projects/serial.ts';

export type BoardFile = z.infer<typeof BoardFileSchema>;

/** The declared `boards` state file (`state/board/boards/<project>.json`). */
export type BoardFilesDef = StateFileDef<string, BoardFile>;

/** The stored document could not be used; the views say which of their own errors that is. */
class BoardFileDamaged extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'BoardFileDamaged';
  }
}

/**
 * ONE FILE PER PROJECT: `boards/<project>.json` holds whether it uses the board. A project id is a UUID or `unfiled`, never a path, so it cannot
 * escape the folder. A document the kernel's store calls damaged (unparsable, another format, not its schema) is
 * refused and never overwritten: the evidence stays for an operator,.
 */
export class BoardFiles {
  constructor(
    private readonly state: StatePort,
    private readonly file: BoardFilesDef,
    private readonly serial: SerialRun = new KeyedSerial(),
  ) {}

  async read(project: BoardProjectId): Promise<BoardFile | null> {
    const read = await this.state.read(this.file, project);
    if (!read.ok)
      throw new BoardFileDamaged(`refusing to use a damaged board at ${read.error.file}: ${read.error.reason}`);
    if (read.value === undefined) return null;
    if (read.value.project !== project) {
      throw new BoardFileDamaged(`refusing to use a board file that names another project (${project})`);
    }
    return read.value;
  }

  /** Reads, decides and writes one project's document under that project's lock. */
  async transact<T>(
    project: BoardProjectId,
    decide: (current: BoardFile | null) => { readonly next?: BoardFile; readonly result: T },
  ): Promise<T> {
    return await this.serial.run(project, async () => {
      const mutation = decide(await this.read(project));
      if (mutation.next !== undefined) await this.state.write(this.file, mutation.next, project);
      return mutation.result;
    });
  }
}

/** The switches of {@link BoardFiles}. */
export class BoardSwitchFiles implements BoardSwitchStore {
  constructor(private readonly files: BoardFiles) {}

  async read(projectId: BoardProjectId): Promise<BoardSwitch | null> {
    return await this.guarded(async () => {
      const file = await this.files.read(projectId);
      return file === null || file.switch.setBy === 'default' ? null : file.switch;
    });
  }

  async set(projectId: BoardProjectId, on: boolean, at: string): Promise<BoardSwitch> {
    return await this.guarded(async () =>
      this.files.transact(projectId, () => {
        const next: BoardFile = {
          format: 1,
          project: projectId,
          switch: { projectId, on, setBy: 'owner', setAt: at as BoardSwitch['setAt'] },
        };
        return { next, result: next.switch };
      }),
    );
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BoardFileDamaged) throw new BoardSwitchUnavailableError(error.detail);
      throw error;
    }
  }
}
