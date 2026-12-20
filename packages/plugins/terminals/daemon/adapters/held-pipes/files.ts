import type { SpawnPort, StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import { constants, hostUserId, lstat, open } from '../host/fs.ts';
import { HELD_FILES } from '../../lib/held-pipes/launch-line.ts';
import type { HeldOutput } from './follower.ts';

const GENERATION = /^[a-f0-9]{24}$/u;
const OWN_FILES = [...Object.values(HELD_FILES), 'exit.tmp', 'identity.tmp'] as const;
/** A refused cleanup consumes a slot; we never accumulate more generations indefinitely. */
const MAX_GENERATIONS = 4;

export class HeldFiles {
  constructor(
    private readonly state: Pick<
      StatePort,
      'pathOf' | 'stat' | 'createPrivateDirectory' | 'remove' | 'removeEmptyDirectory' | 'write'
    >,
    private readonly tree: StateFileDef,
    private readonly spawn: SpawnPort,
  ) {}
  directory(name: string): string {
    return this.state.pathOf(this.tree, name);
  }
  path(name: string, file: string): string {
    return this.state.pathOf(this.tree, `${name}/${file}`);
  }

  async create(
    ferret: string,
    generation: string,
  ): Promise<Result<string, 'no-folder' | 'no-pipe' | 'generation-limit'>> {
    try {
      const folder = await this.state.stat(this.tree, ferret);
      if (folder === undefined) await this.state.createPrivateDirectory(this.tree, ferret);
      else if (folder.kind !== 'directory') return err('no-folder');
      const history = await this.text(ferret, 'generations');
      if (history === undefined && (await this.state.stat(this.tree, `${ferret}/generations`)) !== undefined)
        return err('no-folder');
      const previous = history === undefined || history === '' ? [] : history.split('\n');
      if (previous.length > MAX_GENERATIONS || previous.some(token => !GENERATION.test(token))) return err('no-folder');
      const remaining: string[] = [];
      for (const token of previous) if (!(await this.#clean(`${ferret}/${token}`))) remaining.push(token);
      if (remaining.length >= MAX_GENERATIONS) return err('generation-limit');
      const name = `${ferret}/${generation}`;
      // Reserve BEFORE mkdir: a daemon killed at any later step still accounts for the directory it might leave.
      await this.state.write(this.tree, [...remaining, generation].join('\n') as never, `${ferret}/generations`);
      await this.state.createPrivateDirectory(this.tree, name);
      const pipe = await this.spawn.run('mkfifo', ['-m', '600', this.path(name, HELD_FILES.input)]);
      if (pipe.exitCode !== 0) return err('no-pipe');
      await this.state.write(this.tree, '' as never, `${name}/${HELD_FILES.lock}`);
      await this.state.write(this.tree, `${generation}\n` as never, `${ferret}/current`);
      return ok(this.directory(name));
    } catch {
      return err('no-folder');
    }
  }

  async #clean(name: string): Promise<boolean> {
    try {
      const entry = await this.state.stat(this.tree, name);
      if (entry === undefined) return true;
      if (entry.kind !== 'directory') return false;
      const folder = await lstat(this.directory(name));
      if (folder.uid !== hostUserId || (folder.mode & 0o777) !== 0o700) return false;
      for (const file of OWN_FILES) {
        const child = await lstat(this.path(name, file)).catch(() => undefined);
        if (child === undefined) continue;
        if (!child.isFile() && !(file === HELD_FILES.input && child.isFIFO())) return false;
        await this.state.remove(this.tree, `${name}/${file}`);
      }
      await this.state.removeEmptyDirectory(this.tree, name);
      return true;
    } catch {
      return false;
    }
  }

  /** Metadata is bounded and opened without following a final link; no stderr is ever read. */
  async text(name: string, file: string): Promise<string | undefined> {
    try {
      if ((await this.state.stat(this.tree, name))?.kind !== 'directory') return undefined;
      const handle = await open(
        this.path(name, file),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        if (!(await handle.stat()).isFile()) return undefined;
        const bytes = new Uint8Array(257);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        return bytesRead > 256 ? undefined : new TextDecoder().decode(bytes.subarray(0, bytesRead)).trim();
      } finally {
        await handle.close();
      }
    } catch {
      return undefined;
    }
  }
  async current(ferret: string): Promise<string | undefined> {
    const value = await this.text(ferret, 'current');
    return value !== undefined && GENERATION.test(value) ? value : undefined;
  }
  async number(name: string, file: string): Promise<number | undefined> {
    const value = await this.text(name, file);
    return value !== undefined && /^\d{1,15}$/u.test(value) ? Number(value) : undefined;
  }
  async pane(name: string, generation: string): Promise<string | undefined> {
    const value = await this.text(name, HELD_FILES.identity);
    const words = value?.split(' ');
    return words?.[0] === generation && /^%\d+$/u.test(words[1] ?? '') ? words[1] : undefined;
  }
  /** Whether a shell ever wrote its identity, independent of the metadata being readable or well-formed. */
  async hasIdentity(name: string): Promise<boolean | undefined> {
    return await this.state.stat(this.tree, `${name}/${HELD_FILES.identity}`).then(
      found => found !== undefined,
      () => undefined,
    );
  }
  async hasPipe(name: string): Promise<boolean> {
    if ((await this.state.stat(this.tree, name))?.kind !== 'directory') return false;
    return (await lstat(this.path(name, HELD_FILES.input)).catch(() => undefined))?.isFIFO() === true;
  }
  async output(name: string): Promise<HeldOutput> {
    if ((await this.state.stat(this.tree, name))?.kind !== 'directory')
      throw new Error('output folder is not a directory');
    const handle = await open(
      this.path(name, HELD_FILES.output),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    if (!(await handle.stat()).isFile()) {
      await handle.close();
      throw new Error('output is not a regular file');
    }
    return {
      read: async offset => {
        const bytes = new Uint8Array(64 * 1024);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
        return bytes.subarray(0, bytesRead);
      },
      close: async () => {
        await handle.close();
      },
    };
  }
}
