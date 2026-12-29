import type { SpawnPort, StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { err, ok, type Result } from '@ferretry/std';
import { constants, hostUserId, lstat, open } from '../host/fs.ts';
import type { PunchHole } from './punch-hole.ts';
import { HELD_FILES, HELD_TEMP_FILES } from '../../lib/held-pipes/launch-line.ts';
import { HELD_PIPE_FORMAT } from '../../../contract/held-pipes.ts';
import type { HeldOutput } from './follower.ts';

const GENERATION = /^[a-f0-9]{24}$/u;
/** What stands beside the generations in a ferret's folder. */
const FERRET_FILES: readonly string[] = ['generations', 'current'];
const OWN_FILES = [...Object.values(HELD_FILES), ...HELD_TEMP_FILES] as const;
/** A refused cleanup consumes a slot; we never accumulate more generations indefinitely. */
const MAX_GENERATIONS = 4;

export class HeldFiles {
  constructor(
    private readonly state: Pick<
      StatePort,
      'pathOf' | 'stat' | 'createPrivateDirectory' | 'remove' | 'removeEmptyDirectory' | 'write' | 'list' | 'entries'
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
      // The protocol number is on disk before anything can start the agent; `seen` is what the holder's watcher looks at for "a daemon came".
      await this.state.write(this.tree, `${HELD_PIPE_FORMAT}\n` as never, `${name}/${HELD_FILES.format}`);
      await this.state.write(this.tree, '' as never, `${name}/${HELD_FILES.seen}`);
      await this.state.write(this.tree, `${generation}\n` as never, `${ferret}/current`);
      return ok(this.directory(name));
    } catch {
      return err('no-folder');
    }
  }

  /** Every ferret that has a folder here. */
  async ferrets(): Promise<readonly string[]> {
    return await this.state.list(this.tree);
  }

  /**
   * One ferret's whole folder goes: each generation, then the two files beside them, then the folder. Only what this file makes is ever
   * removed, name by name; anything else in it (a link too) keeps the folder. `false` when something of it is still there.
   */
  async removeFerret(ferret: string): Promise<boolean> {
    try {
      const inside = await this.state.entries(this.tree, ferret);
      const ours = inside.every(entry =>
        entry.kind === 'directory'
          ? GENERATION.test(entry.name)
          : entry.kind === 'file' && FERRET_FILES.includes(entry.name),
      );
      if (!ours) return false;
      for (const entry of inside)
        if (entry.kind === 'directory' && !(await this.#clean(`${ferret}/${entry.name}`))) return false;
      for (const file of FERRET_FILES) await this.state.remove(this.tree, `${ferret}/${file}`);
      await this.state.removeEmptyDirectory(this.tree, ferret);
      return true;
    } catch {
      return false;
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
  /** The script the pane runs: 0600, in the generation's folder, deleted by the script itself (and here after a refused start). */
  async writeRun(name: string, script: string): Promise<void> {
    await this.state.write(this.tree, script as never, `${name}/${HELD_FILES.run}`);
  }
  async removeRun(name: string): Promise<void> {
    await this.state.remove(this.tree, `${name}/${HELD_FILES.run}`).catch(() => undefined);
  }
  async hasRun(name: string): Promise<boolean> {
    return (await this.state.stat(this.tree, `${name}/${HELD_FILES.run}`).catch(() => undefined)) !== undefined;
  }
  /** The attached daemon's sign of life: the holder reads the age of this file. */
  async touchSeen(name: string): Promise<void> {
    await this.state.write(this.tree, '' as never, `${name}/${HELD_FILES.seen}`).catch(() => undefined);
  }
  /** What the `format` file holds (trimmed, bounded), or undefined when it is missing or unreadable. */
  async format(name: string): Promise<string | undefined> {
    return await this.text(name, HELD_FILES.format);
  }
  /** The size of `out.jsonl` and when it last changed (epoch ms), for a caller that waits until an agent is quiet. */
  async outputInfo(name: string): Promise<{ readonly bytes: number; readonly changedAt: number } | undefined> {
    const found = await lstat(this.path(name, HELD_FILES.output)).catch(() => undefined);
    return found?.isFile() === true ? { bytes: found.size, changedAt: found.mtimeMs } : undefined;
  }
  /** How many bytes from the start the daemon has given back (written BEFORE each hole), 0 when none. */
  async erased(name: string): Promise<number> {
    return (await this.number(name, HELD_FILES.erased)) ?? 0;
  }
  async markErased(name: string, upTo: number): Promise<void> {
    await this.state.write(this.tree, `${upTo}\n` as never, `${name}/${HELD_FILES.erased}`);
  }
  /** Why the holder ended its agent, when a limit did. */
  async endedReason(name: string): Promise<'too-much-unread' | 'nobody-came' | undefined> {
    const value = await this.text(name, HELD_FILES.ended);
    return value === 'too-much-unread' || value === 'nobody-came' ? value : undefined;
  }
  /**
   * Finds out, in THIS folder, whether the disk can punch a hole: 8 KiB of real bytes, the first 4 KiB punched, the blocks must fall.
   * A disk that cannot (btrfs-style refusals, some network or compressed volumes) says no, and the launch is refused with its own word.
   */
  async canErase(name: string, punch: PunchHole): Promise<boolean> {
    try {
      await this.state.write(this.tree, 'x'.repeat(8192) as never, `${name}/${HELD_FILES.probe}`);
      const handle = await open(this.path(name, HELD_FILES.probe), constants.O_WRONLY | constants.O_NOFOLLOW);
      try {
        const before = (await handle.stat()).blocks;
        const made = punch.punch(handle.fd, 4096);
        return made && (await handle.stat()).blocks < before;
      } finally {
        await handle.close();
      }
    } catch {
      return false;
    } finally {
      await this.state.remove(this.tree, `${name}/${HELD_FILES.probe}`).catch(() => undefined);
    }
  }
  /** `out.jsonl` opened for writing (never following a link) so the hole can be made; the agent's own append goes on. */
  async eraser(name: string, punch: PunchHole): Promise<HeldEraser> {
    const handle = await open(this.path(name, HELD_FILES.output), constants.O_WRONLY | constants.O_NOFOLLOW);
    return {
      size: async () => (await handle.stat()).size,
      punch: to => punch.punch(handle.fd, to),
      close: async () => {
        await handle.close();
      },
    };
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

/** The output file opened for writing, only to make holes in it. */
export interface HeldEraser {
  size(): Promise<number>;
  punch(to: number): boolean;
  close(): Promise<void>;
}
