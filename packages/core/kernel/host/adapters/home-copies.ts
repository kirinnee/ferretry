/**
 * THE COPIES AN UPDATE LEAVES BESIDE THE FERRETRY FOLDER (`<home>-before-<YYYYMMDD-HHMMSS>`, `scripts/release/update.sh` and
 * `nix-update.sh`): how many there are, how big, and the one act that deletes the older ones. Nothing here runs by itself.
 *
 * WHAT IS NEVER DELETED: the newest {@link KEPT_COPIES}, and the copy `back` would go back to, which can be older than those: `back`
 * needs the programs (or the Nix generation) beside a copy, and an update that found the same programs leaves none.
 *
 * A copy is RENAMED first (`<home>-deleting-<date>`) and only then emptied: one that was cut off half way must never look like a whole one.
 */
import { lstat, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { DeleteCopiesOutcome, HomeCopies } from '../../contract/ports.ts';

/** How many of the newest copies always stay. */
export const KEPT_COPIES = 3;

const STAMP = '[0-9]{8}-[0-9]{6}';

/** Runs a program to its end and answers its exit code and output. A suite watches the call instead. */
export type RunToEnd = (argv: readonly string[]) => Promise<{ readonly code: number; readonly out: string }>;

const runToEnd: RunToEnd = async argv => {
  const child = Bun.spawn([...argv], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
  const out = await new Response(child.stdout).text();
  return { code: await child.exited, out };
};

const isFile = async (path: string): Promise<boolean> =>
  await lstat(path).then(
    found => found.isFile(),
    () => false,
  );

export class HomeCopiesOnDisk {
  readonly #home: string;
  readonly #run: RunToEnd;
  #deleting: Promise<void> | undefined;

  constructor(home: string, run: RunToEnd = runToEnd) {
    this.#home = home;
    this.#run = run;
  }

  #path(kind: 'before' | 'deleting', stamp: string): string {
    return `${this.#home}-${kind}-${stamp}`;
  }

  /** The dates of the folders of one kind, the newest first. Only this person's own, on the disk the Ferretry folder is on. */
  async #stamps(kind: 'before' | 'deleting'): Promise<readonly string[]> {
    const parent = dirname(this.#home);
    const name = new RegExp(`^${RegExp.escape(basename(this.#home))}-${kind}-(${STAMP})$`, 'u');
    const place = await lstat(parent);
    const found: string[] = [];
    for (const entry of await readdir(parent)) {
      const stamp = name.exec(entry)?.[1];
      if (stamp === undefined) continue;
      const folder = await lstat(join(parent, entry)).catch(() => undefined);
      // A link, another person's folder or a disk of its own is not what an update made.
      if (folder?.isDirectory() === true && folder.uid === process.getuid?.() && folder.dev === place.dev)
        found.push(stamp);
    }
    return found.sort().reverse();
  }

  /** The copy `back` takes: the newest one with its programs (`update.sh`) or its Nix generation (`nix-update.sh`) beside it. */
  async #wayBack(stamps: readonly string[]): Promise<readonly string[]> {
    const programs = stamps.map(async stamp => {
      const copy = this.#path('before', stamp);
      const parts = [`${copy}.programs/fy`, `${copy}.programs/fyd`, `${copy}/home.json`];
      return (await Promise.all(parts.map(isFile))).every(Boolean) ? stamp : undefined;
    });
    const generation = stamps.map(async stamp =>
      (await isFile(`${this.#path('before', stamp)}.nix-generation`)) ? stamp : undefined,
    );
    const first = async (each: readonly Promise<string | undefined>[]): Promise<string | undefined> =>
      (await Promise.all(each)).find(stamp => stamp !== undefined);
    return [await first(programs), await first(generation)].filter(stamp => stamp !== undefined);
  }

  /** The dates that may be deleted, the newest first. */
  async #older(stamps: readonly string[]): Promise<readonly string[]> {
    const kept = new Set([...stamps.slice(0, KEPT_COPIES), ...(await this.#wayBack(stamps))]);
    return stamps.filter(stamp => !kept.has(stamp));
  }

  async read(): Promise<HomeCopies> {
    const [stamps, unfinished] = [await this.#stamps('before'), await this.#stamps('deleting')];
    const older = new Set(await this.#older(stamps));
    const folders = [
      ...stamps.map(stamp => this.#path('before', stamp)),
      ...unfinished.map(stamp => this.#path('deleting', stamp)),
    ];
    const sizes = new Map<string, number>();
    if (folders.length > 0)
      for (const line of (await this.#run(['du', '-sk', '--', ...folders])).out.split('\n')) {
        const [kilobytes, path] = line.split('\t');
        if (path !== undefined) sizes.set(path, Number.parseInt(kilobytes ?? '', 10) || 0);
      }
    const of = (path: string): number => sizes.get(path) ?? 0;
    return {
      copies: stamps.map(stamp => ({
        stamp,
        kilobytes: of(this.#path('before', stamp)),
        older: older.has(stamp),
      })),
      unfinishedKilobytes: unfinished.reduce((sum, stamp) => sum + of(this.#path('deleting', stamp)), 0),
      deleting: this.#deleting !== undefined,
    };
  }

  /**
   * Deletes exactly the copies a person was shown, and what an earlier deletion left. A list that is not the list of now (another
   * update ran, somebody deleted one by hand) deletes nothing. The answer comes when they are renamed; emptying them goes on after it.
   */
  async deleteOlder(shown: readonly string[]): Promise<DeleteCopiesOutcome> {
    if (this.#deleting !== undefined) return { kind: 'busy' };
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#deleting = promise;
    const done = (): void => {
      this.#deleting = undefined;
      resolve();
    };
    try {
      const older = await this.#older(await this.#stamps('before'));
      if ([...shown].sort().join() !== [...older].sort().join()) {
        done();
        return { kind: 'changed' };
      }
      for (const stamp of older) {
        await rename(this.#path('before', stamp), this.#path('deleting', stamp));
        await rm(`${this.#path('before', stamp)}.nix-generation`, { force: true });
      }
      const folders = (await this.#stamps('deleting')).map(stamp => this.#path('deleting', stamp));
      if (folders.length === 0) done();
      else void this.#run(['rm', '-rf', '--one-file-system', '--', ...folders]).then(done, done);
      return { kind: 'started' };
    } catch (error) {
      done();
      throw error;
    }
  }
}
