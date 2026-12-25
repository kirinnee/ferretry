import { randomUUID } from 'node:crypto';
import { link, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { StagedRelease, StandalonePendingState, StandaloneDaemonState } from '../../lib/update/ports.ts';

const JOURNAL = '.update-transaction.json';
const Journal = z.strictObject({
  attempt: z.string().uuid(),
  phase: z.enum(['swapping', 'activated', 'committed', 'restored']),
  daemon: z.strictObject({ running: z.boolean(), home: z.string().refine(isAbsolute) }).optional(),
  targets: z
    .array(z.strictObject({ name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u), existed: z.boolean() }))
    .min(1),
});
type Journal = z.infer<typeof Journal>;
export type ReleaseRename = (from: string, to: string) => Promise<void>;

/**
 * Durable undo journal. `swapping` while the live names are replaced, `activated` once they all are, and `committed` ONLY after the
 * caller proved the new set healthy. Anything short of `committed` is an update nobody verified, so the next run puts the old set back
 * before it stages anything — the backups of such an activation are never discarded.
 */
export class StandaloneTransaction {
  readonly #attempt = new Map<string, string>();
  constructor(private readonly move: ReleaseRename = rename) {}

  /** Puts the old set back when an unverified activation is waiting; answers whether it did. */
  async recover(directory: string): Promise<boolean> {
    const journal = await this.#read(directory);
    if (journal === undefined || journal.phase === 'committed') return false;
    if (journal.phase !== 'restored') await this.#rollback(directory, journal);
    return true;
  }

  async completeRecovery(directory: string): Promise<void> {
    const journal = await this.#read(directory);
    if (journal?.phase !== 'restored') throw new Error('There is no restored update to reconcile.');
    await rm(join(directory, JOURNAL), { force: true });
    await rm(join(directory, `${JOURNAL}.tmp`), { force: true });
    await syncDirectory(directory);
    this.#attempt.delete(directory);
  }

  async recoveryDaemon(directory: string): Promise<StandaloneDaemonState | undefined> {
    return (await this.#read(directory))?.daemon;
  }

  /** Whether `recover` has work. Read-only; a record that cannot be read counts as work waiting, because it cannot be ruled out. */
  async pending(directory: string): Promise<boolean> {
    return (await this.pendingState(directory)) !== undefined;
  }

  async pendingState(directory: string): Promise<StandalonePendingState | undefined> {
    try {
      const journal = await this.#read(directory);
      return journal?.phase === 'committed' ? undefined : journal?.phase;
    } catch {
      return 'unreadable';
    }
  }

  /** This attempt's activation passed its health check. From here no run undoes it; the backups wait for the next swap. */
  async commit(directory: string): Promise<void> {
    const journal = await this.#read(directory);
    if (
      journal === undefined ||
      journal.attempt !== this.#attempt.get(directory) ||
      (journal.phase !== 'activated' && journal.phase !== 'committed')
    )
      throw new Error('There is no activation of this attempt to commit.');
    await this.#write(directory, { ...journal, phase: 'committed' });
    this.#attempt.delete(directory);
  }

  async swap(staged: StagedRelease, daemon?: StandaloneDaemonState): Promise<void> {
    const { directory, names } = staged;
    this.#attempt.delete(directory);
    if (await this.recover(directory))
      throw new Error('The previous binaries are restored; daemon recovery is pending.');
    // Check the WHOLE generation before moving a live executable, including a corrupted or incomplete stage.
    for (const name of names) {
      if (!(await stat(join(directory, `${name}.new`))).isFile())
        throw new Error(`The staged ${name} is not a file; nothing changed.`);
    }
    const targets = await Promise.all(
      names.map(async name => ({ name, existed: await present(join(directory, name)) })),
    );
    const journal = Journal.parse({ attempt: randomUUID(), phase: 'swapping', targets, daemon });
    // `recover` left only a COMMITTED generation (or none): it is no longer an undo plan for this attempt. Retire its
    // journal BEFORE cleaning backups: even a failed cleanup must never roll back only part of that earlier generation.
    await rm(join(directory, JOURNAL), { force: true });
    await syncDirectory(directory);
    for (const { name } of targets) await rm(join(directory, `${name}.previous`), { force: true });
    this.#attempt.set(directory, journal.attempt);
    await this.#write(directory, journal);
    try {
      for (const { name, existed } of targets) {
        const live = join(directory, name);
        // Keep every live executable callable, including fy itself, so the next updater can repair a crash.
        // A backup is another name for the old inode; activation then atomically replaces the live name.
        if (existed) {
          await link(live, `${live}.previous`);
          await syncDirectory(directory);
        }
        await this.move(`${live}.new`, live);
        await syncDirectory(directory);
      }
      await this.#write(directory, { ...journal, phase: 'activated' });
    } catch (error) {
      // The caller has no undo callback until swap returns, so the current attempt must undo itself.
      await this.rollback(directory);
      throw error;
    }
  }

  /**
   * The new set STAYS. A swap cut short can hold a MIXED set (some programs new, some old): it is finished FORWARD from the
   * staged `.new` files and then made final. A program is known to be new when its `.new` is gone and its backup (or, for a
   * program that did not exist before, the program itself) is there; one that is neither new nor has its staged file any more
   * cannot be finished, and that is said with the name, never left as a mixed set in silence.
   */
  async settle(directory: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: string }> {
    const journal = await this.#read(directory);
    if (journal === undefined || journal.phase === 'committed') return { ok: true };
    if (journal.phase === 'restored') return { ok: false, why: 'the old programs were already put back' };
    const pending: { name: string; existed: boolean }[] = [];
    for (const { name, existed } of journal.targets) {
      const live = join(directory, name);
      const hasNew = await present(`${live}.new`);
      const done = !hasNew && (existed ? await present(`${live}.previous`) : await present(live));
      if (done) continue;
      if (!hasNew) return { ok: false, why: `the staged ${name} is gone and ${name} is still the old one` };
      pending.push({ name, existed });
    }
    for (const { name, existed } of pending) {
      const live = join(directory, name);
      if (existed && !(await present(`${live}.previous`))) {
        await link(live, `${live}.previous`);
        await syncDirectory(directory);
      }
      await this.move(`${live}.new`, live);
      await syncDirectory(directory);
    }
    await this.#write(directory, { ...journal, phase: 'committed' });
    this.#attempt.delete(directory);
    return { ok: true };
  }

  async rollback(directory: string): Promise<void> {
    const journal = await this.#read(directory);
    if (journal === undefined || journal.attempt !== this.#attempt.get(directory)) return;
    await this.#rollback(directory, journal);
  }

  async #rollback(directory: string, journal: Journal): Promise<void> {
    // Undo is itself recoverable: a crash during restoration must not leave an "activated" journal over a mixed set.
    await this.#write(directory, { ...journal, phase: 'swapping' });
    for (const { name, existed } of journal.targets) {
      const live = join(directory, name);
      if (existed && (await present(`${live}.previous`))) await this.move(`${live}.previous`, live);
      else if (!existed) await rm(live, { force: true });
      await rm(`${live}.previous`, { force: true });
      await rm(`${live}.new`, { force: true });
      await syncDirectory(directory);
    }
    await this.#write(directory, { ...journal, phase: 'restored' });
  }

  async #read(directory: string): Promise<Journal | undefined> {
    let text: string;
    try {
      text = await readFile(join(directory, JOURNAL), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    return Journal.parse(JSON.parse(text));
  }

  async #write(directory: string, value: Journal): Promise<void> {
    const temporary = join(directory, `${JOURNAL}.tmp`);
    const file = await open(temporary, 'w', 0o600);
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await this.move(temporary, join(directory, JOURNAL));
    await syncDirectory(directory);
  }
}

async function present(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function syncDirectory(directory: string): Promise<void> {
  const file = await open(directory, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
