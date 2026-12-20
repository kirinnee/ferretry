import type { FerretId, SpawnPort, StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import { lstat, readFile, stat } from '../host/fs.ts';
import { HELD_FILES } from '../../lib/held-pipes/launch-line.ts';

/** The files a held child's folder may hold, and so the only names this class ever removes. */
const OWN_FILES = [
  HELD_FILES.input,
  HELD_FILES.output,
  HELD_FILES.errors,
  HELD_FILES.pid,
  HELD_FILES.exit,
  `${HELD_FILES.exit}.tmp`,
  HELD_FILES.lock,
  HELD_FILES.start,
] as const;

/**
 * A held child's folder: `<state>/held-pipes/<ferret>/`, a private (0700) opaque tree of this plugin. The shell in the pane writes
 * the pid, the output and the exit into it; the daemon makes the folder and the pipe and reads the rest with plain reads. It never
 * appends to the output and never rotates it (a rename leaves the child writing into the old file: spike S1).
 */
export class HeldFiles {
  constructor(
    private readonly state: Pick<
      StatePort,
      'pathOf' | 'createPrivateDirectory' | 'remove' | 'removeEmptyDirectory' | 'write'
    >,
    private readonly tree: StateFileDef,
    private readonly spawn: SpawnPort,
  ) {}

  directory(ferret: FerretId): string {
    return this.state.pathOf(this.tree, ferret);
  }

  path(ferret: FerretId, file: string): string {
    return this.state.pathOf(this.tree, `${ferret}/${file}`);
  }

  /** A clean folder with a new pipe in it (mode 0600), after the files of a child that ended are removed. */
  async reset(ferret: FerretId): Promise<Result<string, 'no-folder' | 'no-pipe'>> {
    for (const file of OWN_FILES) await this.state.remove(this.tree, `${ferret}/${file}`).catch(() => undefined);
    await this.state.removeEmptyDirectory(this.tree, ferret).catch(() => undefined);
    const made = await this.state.createPrivateDirectory(this.tree, ferret).then(
      () => true,
      () => false,
    );
    if (!made) return err('no-folder');
    // `mkfifo` refuses an existing path, so no race is won by planting a file first; the shell re-checks it is a pipe, not a link.
    const pipe = await this.spawn.run('mkfifo', ['-m', '600', this.path(ferret, HELD_FILES.input)]);
    return pipe.exitCode === 0 ? ok(this.directory(ferret)) : err('no-pipe');
  }

  /** A whole number a file holds, or nothing when the file is absent or holds anything else. */
  async number(ferret: FerretId, file: string): Promise<number | undefined> {
    const text = await readFile(this.path(ferret, file), 'utf8').catch(() => undefined);
    if (text === undefined || !/^\d{1,15}\s*$/u.test(text)) return undefined;
    return Number(text.trim());
  }

  async writeNumber(ferret: FerretId, file: string, value: number): Promise<void> {
    await this.state.write(this.tree, `${value}\n` as never, `${ferret}/${file}`);
  }

  /** The size of the output file now, or nothing when it does not exist. */
  async outputSize(ferret: FerretId): Promise<number | undefined> {
    return await stat(this.path(ferret, HELD_FILES.output)).then(
      found => found.size,
      () => undefined,
    );
  }

  /** Whether the folder has a real named pipe (never a link and never a plain file) as its input. */
  async hasPipe(ferret: FerretId): Promise<boolean> {
    const found = await lstat(this.path(ferret, HELD_FILES.input)).catch(() => undefined);
    return found?.isFIFO() === true;
  }
}
