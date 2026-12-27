/**
 * THE COPIES AN UPDATE LEAVES BESIDE THE FERRETRY FOLDER (`<home>-before-<YYYYMMDD-HHMMSS>`, `scripts/release/update.sh` and
 * `nix-update.sh`): how many there are, how big, and the one act that deletes the older ones. Nothing here runs by itself.
 *
 * WHAT IS NEVER DELETED: the newest {@link KEPT_COPIES}, and the copy `back` would go back to, which can be older than those: `back`
 * needs the programs (or the Nix generation) beside a copy, and an update that found the same programs leaves none.
 *
 * A copy is RENAMED first ({@link deletingCopy}) and only then emptied: one that was cut off half way must never look like a whole one.
 * The new name still begins like a copy's, so the fence around every other home (`contract/home.ts`) holds: it has the logins in it.
 */
import { lstat, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { DeleteCopiesOutcome, HomeCopies } from '../../contract/ports.ts';

/** How many of the newest copies always stay. */
export const KEPT_COPIES = 3;

const STAMP = '[0-9]{8}-[0-9]{6}';
const DELETING = '.deleting';

const copyOf = (home: string, stamp: string): string => `${home}-before-${stamp}`;
/** What a copy is called from the press until it is gone. */
export const deletingCopy = (home: string, stamp: string): string => `${copyOf(home, stamp)}${DELETING}`;

/** Runs a program to its end and answers its exit code and output. A suite watches the call instead. */
export type RunToEnd = (argv: readonly string[]) => Promise<{ readonly code: number; readonly out: string }>;

/** Behind everything else on the disk and the processor, where the computer has the programs for it. */
const quietly = (): readonly string[] => [
  ...(Bun.which('nice') === null ? [] : ['nice', '-n', '19']),
  ...(Bun.which('ionice') === null ? [] : ['ionice', '-c', '3']),
];

const runToEnd: RunToEnd = async argv => {
  const child = Bun.spawn([...quietly(), ...argv], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
  const out = await new Response(child.stdout).text();
  return { code: await child.exited, out };
};

const isFile = async (path: string): Promise<boolean> =>
  await lstat(path).then(
    found => found.isFile(),
    () => false,
  );

export class HomeCopiesOnDisk {
  readonly #named: string;
  readonly #run: RunToEnd;
  /** A copy never changes, so each is measured once. */
  readonly #sizes = new Map<string, number>();
  #measuring: Promise<void> | undefined;
  #deleting = false;
  #failed = false;

  constructor(home: string, run: RunToEnd = runToEnd) {
    this.#named = home;
    this.#run = run;
  }

  /** The scripts put the copies beside the REAL folder, also when the home is a link to it. */
  async #home(): Promise<string> {
    return await realpath(this.#named).catch(() => this.#named);
  }

  /** The dates of the copies, or of the ones being deleted, the newest first. Only this person's own, on the disk they stand on. */
  async #stamps(home: string, ending: '' | typeof DELETING): Promise<readonly string[]> {
    const parent = dirname(home);
    const name = new RegExp(`^${RegExp.escape(basename(home))}-before-(${STAMP})${RegExp.escape(ending)}$`, 'u');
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

  /** The copies `back` takes: the newest one with its programs (`update.sh`), and with its Nix generation (`nix-update.sh`). */
  async #wayBack(home: string, stamps: readonly string[]): Promise<readonly string[]> {
    const programs = stamps.map(async stamp => {
      const copy = copyOf(home, stamp);
      // `.programs.kept`: left by an installer an older `fy` started; the next run of the script gives it the usual name.
      const sets = ['programs', 'programs.kept'].map(async set => {
        const parts = [`${copy}.${set}/fy`, `${copy}.${set}/fyd`, `${copy}/home.json`];
        return (await Promise.all(parts.map(isFile))).every(Boolean);
      });
      return (await Promise.all(sets)).some(Boolean) ? stamp : undefined;
    });
    const generation = stamps.map(async stamp =>
      (await isFile(`${copyOf(home, stamp)}.nix-generation`)) ? stamp : undefined,
    );
    const first = async (each: readonly Promise<string | undefined>[]): Promise<string | undefined> =>
      (await Promise.all(each)).find(stamp => stamp !== undefined);
    return [await first(programs), await first(generation)].filter(stamp => stamp !== undefined);
  }

  /** Measures what was never measured, once for everybody who asks at the same time. */
  async #measure(folders: readonly string[]): Promise<void> {
    this.#measuring ??= (async () => {
      const fresh = folders.filter(folder => folder.endsWith(DELETING) || !this.#sizes.has(folder));
      if (fresh.length === 0) return;
      for (const line of (await this.#run(['du', '-sk', '--', ...fresh])).out.split('\n')) {
        const [kilobytes, path] = line.split('\t');
        if (path !== undefined) this.#sizes.set(path, Number.parseInt(kilobytes ?? '', 10) || 0);
      }
    })().finally(() => {
      this.#measuring = undefined;
    });
    await this.#measuring;
  }

  /** While a deletion runs the sizes are the ones known before: nothing is read from the disk it works on. */
  async read(): Promise<HomeCopies> {
    const home = await this.#home();
    const [stamps, unfinished] = [await this.#stamps(home, ''), await this.#stamps(home, DELETING)];
    const back = await this.#wayBack(home, stamps);
    const kept = new Set([...stamps.slice(0, KEPT_COPIES), ...back]);
    const folders = [
      ...stamps.map(stamp => copyOf(home, stamp)),
      ...unfinished.map(stamp => deletingCopy(home, stamp)),
    ];
    if (!this.#deleting) await this.#measure(folders);
    const size = (path: string): number => this.#sizes.get(path) ?? 0;
    return {
      copies: stamps.map(stamp => ({ stamp, kilobytes: size(copyOf(home, stamp)), older: !kept.has(stamp) })),
      back: [...back].sort().at(-1) ?? null,
      unfinishedKilobytes: unfinished.reduce((sum, stamp) => sum + size(deletingCopy(home, stamp)), 0),
      deleting: this.#deleting,
      failed: this.#failed,
    };
  }

  /**
   * Deletes exactly the copies a person was shown, and what an earlier deletion left. A list that is not the list of now (another
   * update ran, somebody deleted one by hand) deletes nothing. The answer comes when they are renamed; emptying them goes on after it.
   */
  async deleteOlder(shown: readonly string[]): Promise<DeleteCopiesOutcome> {
    if (this.#deleting) return { kind: 'busy' };
    this.#deleting = true;
    this.#failed = false;
    try {
      const home = await this.#home();
      const stamps = await this.#stamps(home, '');
      const kept = new Set([...stamps.slice(0, KEPT_COPIES), ...(await this.#wayBack(home, stamps))]);
      const older = stamps.filter(stamp => !kept.has(stamp));
      if ([...shown].sort().join() !== [...older].sort().join()) {
        this.#deleting = false;
        return { kind: 'changed' };
      }
      for (const stamp of older) {
        await rename(copyOf(home, stamp), deletingCopy(home, stamp));
        await rm(`${copyOf(home, stamp)}.nix-generation`, { force: true });
      }
      const folders = (await this.#stamps(home, DELETING)).map(stamp => deletingCopy(home, stamp));
      void this.#empty(folders);
      return { kind: 'started' };
    } catch (error) {
      this.#deleting = false;
      throw error;
    }
  }

  async #empty(folders: readonly string[]): Promise<void> {
    try {
      if (folders.length === 0) return;
      const remove = ['rm', '-rf', '--one-file-system', '--', ...folders];
      if ((await this.#run(remove)).code === 0) return;
      // A folder that may not be written to cannot be emptied (a Go module in a login's home): give this person the right, then again.
      await this.#run([
        'find',
        ...folders,
        '-xdev',
        '-type',
        'd',
        '!',
        '-perm',
        '-700',
        '-exec',
        'chmod',
        'u+rwx',
        '{}',
        ';',
      ]);
      this.#failed = (await this.#run(remove)).code !== 0;
    } catch {
      this.#failed = true;
    } finally {
      this.#deleting = false;
    }
  }
}
