/**
 * The folder work of ONE copy. Every step goes through a folder HELD OPEN (`policyCwd`), with names relative and behind `--`; a
 * folder is never worked in by its name twice, and identity (device + inode) is looked at before and after each step.
 *
 * What runs: `mkdir`, `mv -T -n`, `find`, `rmdir` and `git`. Nothing deletes through a name: a part folder is emptied FROM INSIDE (`find . -xdev
 * -mindepth 1 -delete`, cwd = the held part folder) and then `rmdir` takes only an empty one, so a folder swapped in under our name is never
 * emptied. NO `rm` anywhere (not in the manifest). No word of these programs ever reaches a person or a log: only our own sentences.
 *
 * OWN FOLDER: clone into `.fy-copy-<job>` (made by one exclusive `mkdir`), then ONE `mv -T -n` to the final name, which looks first that the
 * name is missing and afterwards that the final name holds OUR folder. Without `mv -T` (a Mac) there is no move at all: the final name is made
 * by the exclusive `mkdir` and cloned into directly.
 * STRAIGHT IN (Linux only): clone `--no-checkout` into the part inside the empty folder, move ONLY its `.git` up, `read-tree`, look at `git
 * status`, then `checkout-index -a -u` (never `-f`, never `git checkout`): a file already there is kept and named.
 */
import type { HeldRoot, KernelPorts } from '@ferretry/kernel/contract';
import type { FolderGate, FolderGateVerdict } from '@ferretry/plugin-projects/contract';
import { minutes, seconds } from '@ferretry/std';
import { GIT_COPY_WORDS } from '../../../contract/index.ts';
import { isEmptyFolder, PART_PREFIX, PLACEMENT_NAMES } from './placement.ts';

type Kernel = Pick<KernelPorts, 'roots' | 'spawn'>;

export interface CopyRun {
  readonly mode: 'straight-in' | 'own-folder';
  /** The real folder the copy goes into (the project's folder, or the base of the own folders). */
  readonly base: string;
  /** The final folder name (own folder). */
  readonly name: string;
  readonly job: string;
  /** The ssh address, built by the daemon from owner and name. */
  readonly address: string;
  readonly env: Readonly<Record<string, string>>;
  readonly verdict: FolderGateVerdict;
  readonly gate: FolderGate;
  readonly signal: AbortSignal;
  readonly progress: (percent: number) => void;
  /** Whether `mv -T` is known (Linux). Without it the own folder is made by `mkdir` and cloned into directly. */
  readonly moveT: boolean;
  /** For "<account> refused": the login named in the sentences. */
  readonly login: string;
}

export type CopyEnd =
  | { readonly kind: 'here'; readonly path: string; readonly words: string }
  | { readonly kind: 'incomplete'; readonly path: string; readonly words: string }
  | { readonly kind: 'failed'; readonly words: string; readonly keyRefused?: true }
  | { readonly kind: 'cancelled'; readonly words: string };

const PART = (job: string): string => `${PART_PREFIX}${job}`;
const GIT_TIME = minutes(60);
const SHORT = seconds(60);
const NAMED = 10;

const first = (names: readonly string[]): string =>
  names.length <= NAMED
    ? names.join(', ')
    : `${names.slice(0, NAMED).join(', ')} and ${String(names.length - NAMED)} more`;

interface Held {
  readonly root: HeldRoot;
  readonly id: string;
}

export class CopyDisk {
  constructor(private readonly kernel: Kernel) {}

  /** The folder held open: its real path is the one judged, and judged again as what the held object really is. */
  async hold(path: string, verdict: FolderGateVerdict): Promise<HeldRoot | undefined> {
    const handle = this.kernel.roots.root('imports', { subfolder: path });
    const self = handle.resolve('');
    if (!self.ok) return undefined;
    if ((await handle.realPath(self.value)) !== path || (await verdict(path)) !== undefined) return undefined;
    const pinned = await handle.pin(self.value, { fence: 'none', write: true });
    if (pinned.rootReal !== path || (await verdict(pinned.rootReal)) !== undefined) {
      await pinned.close();
      return undefined;
    }
    return pinned;
  }

  /** The identity (`dev:ino`) of the directory at `rel` in a held folder; `''` is the folder itself. `undefined` for a link, a file, nothing. */
  async identity(root: HeldRoot, rel: string): Promise<string | undefined> {
    try {
      const target = await root.open(rel, { wantDirectory: true });
      try {
        const id = target.identities.at(-1);
        return id === undefined ? undefined : `${String(id.dev)}:${String(id.ino)}`;
      } finally {
        await target.close();
      }
    } catch {
      return undefined;
    }
  }

  /** What is at `name` in the folder at `base`, asked through the explorer's own held folder: nothing, a link, or something. */
  async lookup(run: Pick<CopyRun, 'gate' | 'base'>, name: string): Promise<'missing' | 'link' | 'present' | undefined> {
    const opened = await run.gate.open(run.base);
    if (!opened.ok) return undefined;
    try {
      return await opened.folder.lookup(name);
    } finally {
      await opened.folder.close();
    }
  }

  /** The names in the folder at `base` right now, or undefined when it cannot be read. */
  async names(run: Pick<CopyRun, 'gate' | 'base'>): Promise<readonly string[] | undefined> {
    const opened = await run.gate.open(run.base);
    if (!opened.ok) return undefined;
    try {
      const read = await opened.folder.entries(PLACEMENT_NAMES + 1);
      return read === undefined || read.more ? undefined : read.entries.map(entry => entry.name);
    } finally {
      await opened.folder.close();
    }
  }

  private async sh(root: HeldRoot, program: string, args: readonly string[], run: CopyRun): Promise<number | null> {
    const done = await this.kernel.spawn.run(program, args, {
      cwd: root.policyCwd,
      env: run.env,
      timeout: SHORT,
      signal: run.signal,
      discardOutput: true,
    });
    return done.exitCode;
  }

  /**
   * Runs git (or another long child) and WAITS for it to end, a cancel included: the child is asked to end, then forced after ten seconds,
   * and this returns only when it is gone. Output is read for a percent and for the two sentences that say the key was refused or the
   * repository is not there: nothing of it is kept, logged or shown.
   */
  private async git(
    root: HeldRoot,
    args: readonly string[],
    run: CopyRun,
    percent = false,
  ): Promise<{ readonly code: number | null; readonly keyRefused: boolean; readonly notFound: boolean }> {
    const child = this.kernel.spawn.start('git', args, { cwd: root.policyCwd, env: run.env, timeout: GIT_TIME });
    let keyRefused = false;
    let notFound = false;
    let tail = '';
    const read = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (chunk.done) return;
        tail = (tail + decoder.decode(chunk.value, { stream: true })).slice(-2000);
        if (/permission denied \(publickey|host key verification failed/iu.test(tail)) keyRefused = true;
        if (/repository not found|could not read from remote repository/iu.test(tail)) notFound = true;
        if (percent) {
          const found = [...tail.matchAll(/(\d{1,3})%/gu)].at(-1);
          if (found?.[1] !== undefined) run.progress(Math.min(100, Number(found[1])));
        }
      }
    };
    const onAbort = (): void => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
    };
    if (run.signal.aborted) onAbort();
    run.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const [code] = await Promise.all([child.exited, read(child.stdout), read(child.stderr)]);
      return { code, keyRefused, notFound };
    } finally {
      run.signal.removeEventListener('abort', onAbort);
    }
  }

  /** Makes the part folder by ONE exclusive `mkdir`, holds it, and proves the held object is the folder that was made. */
  private async makePart(base: HeldRoot, run: CopyRun, part: string): Promise<Held | undefined> {
    if ((await this.sh(base, 'mkdir', ['-m', '700', '--', part], run)) !== 0) return undefined;
    const made = await this.identity(base, part);
    if (made === undefined) return undefined;
    const root = await this.hold(`${run.base === '/' ? '' : run.base}/${part}`, run.verdict).catch(() => undefined);
    if (root === undefined) return undefined;
    if ((await this.identity(root, '')) !== made) {
      await root.close();
      return undefined;
    }
    return { root, id: made };
  }

  /**
   * Takes our part folder away AFTER git and every child of ours ended: it is emptied from inside (the held part folder), then `rmdir`
   * takes the empty folder from the held parent. Only when the held name still has our identity. `false` = something is left and the
   * caller says so; nothing is ever shown as removed that is not.
   */
  private async discard(base: HeldRoot, held: Held, run: CopyRun, part: string): Promise<boolean> {
    if ((await this.identity(base, part)) !== held.id || (await this.identity(held.root, '')) !== held.id) return false;
    if ((await this.sh(held.root, 'find', ['.', '-xdev', '-mindepth', '1', '-delete'], run).catch(() => null)) !== 0)
      return false;
    if ((await this.identity(base, part)) !== held.id) return false;
    return (await this.sh(base, 'rmdir', ['--', part], run).catch(() => null)) === 0;
  }

  /** One copy of a repository into its own folder. */
  async ownFolder(run: CopyRun): Promise<CopyEnd> {
    const part = run.moveT ? PART(run.job) : run.name;
    const place = `${run.base === '/' ? '' : run.base}/${run.name}`;
    let base: HeldRoot | undefined;
    let held: Held | undefined;
    try {
      base = await this.hold(run.base, run.verdict);
      if (base === undefined)
        return { kind: 'failed', words: 'The folder is not there any more, or is not allowed, so nothing was copied.' };
      if ((await this.lookup(run, run.name)) !== 'missing')
        return { kind: 'failed', words: `A folder called ${run.name} is there already, so nothing was copied.` };
      held = await this.makePart(base, run, part);
      if (held === undefined)
        return { kind: 'failed', words: 'The folder for the copy could not be made, so nothing was copied.' };
      const cloned = await this.git(
        held.root,
        ['clone', '--progress', '--no-template', '--', run.address, '.'],
        run,
        true,
      );
      if (run.signal.aborted) return await this.ended(base, held, run, part, 'cancelled');
      if (cloned.code !== 0) return await this.ended(base, held, run, part, 'failed', cloned);
      if (!run.moveT) {
        await held.root.close();
        return { kind: 'here', path: place, words: GIT_COPY_WORDS.here };
      }
      // The ONE move: the final name must be missing right now, our part must still be ours, and afterwards the final name must hold it.
      if ((await this.lookup(run, run.name)) !== 'missing' || (await this.identity(base, part)) !== held.id)
        return await this.ended(
          base,
          held,
          run,
          part,
          'failed',
          undefined,
          `A folder called ${run.name} turned up, so the copy was not moved into place.`,
        );
      await this.sh(base, 'mv', ['-T', '-n', '--', part, run.name], run).catch(() => null);
      const there = await this.identity(base, run.name);
      if (there === held.id && (await this.identity(base, part)) === undefined) {
        await held.root.close();
        return { kind: 'here', path: place, words: GIT_COPY_WORDS.here };
      }
      return await this.ended(base, held, run, part, 'failed', undefined, 'The copy could not be moved into place.');
    } catch {
      return held === undefined || base === undefined
        ? { kind: 'failed', words: 'The copy could not be done.' }
        : await this.ended(base, held, run, part, 'failed');
    } finally {
      await held?.root.close().catch(() => undefined);
      await base?.close().catch(() => undefined);
    }
  }

  /** Failure or Cancel of an own-folder copy: git ended and was waited for; the part folder goes if it is still ours, else it is named. */
  private async ended(
    base: HeldRoot,
    held: Held,
    run: CopyRun,
    part: string,
    kind: 'failed' | 'cancelled',
    git?: { readonly keyRefused: boolean; readonly notFound: boolean },
    why?: string,
  ): Promise<CopyEnd> {
    const gone = await this.discard(base, held, run, part);
    const place = `${run.base === '/' ? '' : run.base}/${part}`;
    const left = gone ? '' : ` ${GIT_COPY_WORDS.leftover(place)}`;
    if (kind === 'cancelled') return { kind: 'cancelled', words: `${GIT_COPY_WORDS.cancelled}${left}` };
    if (git?.keyRefused === true)
      return {
        kind: 'failed',
        keyRefused: true,
        words: `GitHub did not accept the key for @${run.login}, so nothing was copied.${left}`,
      };
    const reason =
      why ??
      (git?.notFound === true
        ? `GitHub did not give @${run.login} this repository.`
        : 'The copy did not finish. Check the connection and try again.');
    return { kind: 'failed', words: `${reason}${left}` };
  }

  /** STRAIGHT IN: see the file's head. Only on Linux, only into an empty folder, only one repository. */
  async straightIn(run: CopyRun): Promise<CopyEnd> {
    const part = PART(run.job);
    const place = run.base;
    let base: HeldRoot | undefined;
    let held: Held | undefined;
    try {
      base = await this.hold(run.base, run.verdict);
      if (base === undefined)
        return { kind: 'failed', words: 'The folder is not there any more, or is not allowed, so nothing was copied.' };
      const before = await this.names(run);
      if (before === undefined || !isEmptyFolder(before) || before.includes('.git'))
        return { kind: 'failed', words: 'The folder is not empty any more, so nothing was copied.' };
      held = await this.makePart(base, run, part);
      if (held === undefined)
        return { kind: 'failed', words: 'The folder for the copy could not be made, so nothing was copied.' };
      const cloned = await this.git(
        held.root,
        ['clone', '--progress', '--no-checkout', '--no-template', '--', run.address, '.'],
        run,
        true,
      );
      if (run.signal.aborted) return await this.ended(base, held, run, part, 'cancelled');
      if (cloned.code !== 0) return await this.ended(base, held, run, part, 'failed', cloned);
      // Before the move: the empty look again through the held folder, `.git` absent altogether, one disk, our part still ours.
      const now = await this.names(run);
      const gitId = await this.identity(held.root, '.git');
      const sameDisk = await this.sameDisk(run, part);
      if (
        now === undefined ||
        !isEmptyFolder(now) ||
        now.includes('.git') ||
        (await this.lookup(run, '.git')) !== 'missing' ||
        gitId === undefined ||
        !sameDisk ||
        (await this.identity(base, part)) !== held.id
      )
        return await this.ended(
          base,
          held,
          run,
          part,
          'failed',
          undefined,
          'The folder changed while it was copied, so nothing was written into it.',
        );
      await this.sh(base, 'mv', ['-T', '-n', '--', `${part}/.git`, '.git'], run).catch(() => null);
      if ((await this.identity(base, '.git')) !== gitId)
        return await this.ended(
          base,
          held,
          run,
          part,
          'failed',
          undefined,
          'The copy could not be moved into place; nothing in the folder was changed.',
        );
      // From here nothing is deleted and nothing is replaced.
      const head = await this.git(base, ['rev-parse', '--verify', '-q', 'HEAD'], run);
      if (head.code !== 0) {
        await this.sh(base, 'rmdir', ['--', part], run).catch(() => null);
        return { kind: 'here', path: place, words: `${GIT_COPY_WORDS.here} It is empty.` };
      }
      const read = await this.git(base, ['read-tree', 'HEAD'], run);
      if (run.signal.aborted || read.code !== 0)
        return await this.backOut(
          base,
          held,
          run,
          part,
          gitId,
          run.signal.aborted ? undefined : 'git could not read the repository.',
        );
      const plan = await this.status(base, run);
      if (plan === undefined)
        return await this.backOut(base, held, run, part, gitId, 'git could not look at the folder.');
      const inTheWay = plan.filter(entry => entry.code !== ' D').map(entry => entry.name);
      if (inTheWay.length > 0)
        return await this.backOut(
          base,
          held,
          run,
          part,
          gitId,
          `These stood in the way: ${first(inTheWay)}. Nothing was written and the folder is as it was.`,
        );
      await this.sh(base, 'rmdir', ['--', part], run).catch(() => null);
      await held.root.close();
      held = undefined;
      const wrote = await this.git(base, ['checkout-index', '-a', '-u'], run);
      return await this.settle(base, run, place, wrote.code, run.signal.aborted);
    } catch {
      return { kind: 'failed', words: 'The copy could not be done.' };
    } finally {
      await held?.root.close().catch(() => undefined);
      await base?.close().catch(() => undefined);
    }
  }

  /** TRY AGAIN of a straight-in copy that stopped after the move: `.git` is there, so only what is missing is written (`checkout-index -a -u`, never `-f`). */
  async resume(run: CopyRun): Promise<CopyEnd> {
    let base: HeldRoot | undefined;
    try {
      base = await this.hold(run.base, run.verdict);
      if (base === undefined)
        return {
          kind: 'failed',
          words: 'The folder is not there any more, or is not allowed, so nothing was written.',
        };
      if ((await this.identity(base, '.git')) === undefined)
        return { kind: 'failed', words: 'The repository in the folder is not there any more, so nothing was written.' };
      const locked = await base.open('.git/index.lock').then(
        async target => {
          await target.close();
          return true;
        },
        () => false,
      );
      if (locked)
        return {
          kind: 'incomplete',
          path: run.base,
          words: `${GIT_COPY_WORDS.incomplete} A lock file of git is left in .git; it is not removed after a restart.`,
        };
      const head = await this.git(base, ['rev-parse', '--verify', '-q', 'HEAD'], run);
      if (head.code !== 0) return { kind: 'here', path: run.base, words: `${GIT_COPY_WORDS.here} It is empty.` };
      const read = await this.git(base, ['read-tree', 'HEAD'], run);
      if (read.code !== 0 || run.signal.aborted) return await this.settle(base, run, run.base, 1, run.signal.aborted);
      const wrote = await this.git(base, ['checkout-index', '-a', '-u'], run);
      return await this.settle(base, run, run.base, wrote.code, run.signal.aborted);
    } catch {
      return { kind: 'failed', words: 'The copy could not be done.' };
    } finally {
      await base?.close().catch(() => undefined);
    }
  }

  /** After the write: `git status` is the verdict, never the exit code alone. Nothing is deleted whatever it says. */
  private async settle(
    base: HeldRoot,
    run: CopyRun,
    place: string,
    code: number | null,
    cancelled: boolean,
  ): Promise<CopyEnd> {
    const after = await this.status(base, run);
    if (after === undefined)
      return {
        kind: 'incomplete',
        path: place,
        words: `${GIT_COPY_WORDS.incomplete} git could not look at the folder.`,
      };
    if (after.length === 0 && code === 0) return { kind: 'here', path: place, words: GIT_COPY_WORDS.here };
    const missing = after.filter(entry => entry.code === ' D').map(entry => entry.name);
    const other = after.filter(entry => entry.code !== ' D').map(entry => entry.name);
    const parts: string[] = [GIT_COPY_WORDS.incomplete];
    if (missing.length > 0) parts.push(`Missing: ${first(missing)}.`);
    if (other.length > 0) parts.push(`Not as in the repository: ${first(other)}.`);
    if (cancelled) parts.unshift(GIT_COPY_WORDS.cancelled);
    return { kind: 'incomplete', path: place, words: parts.join(' ') };
  }

  /** `.git` goes back into the part by the same move and the folder is as it was; the part may then be taken away. */
  private async backOut(
    base: HeldRoot,
    held: Held,
    run: CopyRun,
    part: string,
    gitId: string,
    why: string | undefined,
  ): Promise<CopyEnd> {
    await this.sh(base, 'mv', ['-T', '-n', '--', '.git', `${part}/.git`], run).catch(() => null);
    const back =
      (await this.identity(held.root, '.git')) === gitId && (await this.identity(base, '.git')) === undefined;
    if (!back)
      return {
        kind: 'failed',
        words: `${why ?? 'It was stopped.'} The repository's .git could not be put back: it stays in the folder, nothing was deleted.`,
      };
    const ended = await this.ended(base, held, run, part, run.signal.aborted ? 'cancelled' : 'failed', undefined, why);
    return ended;
  }

  private async sameDisk(run: CopyRun, part: string): Promise<boolean> {
    const opened = await run.gate.open(run.base);
    if (!opened.ok) return false;
    try {
      const outer = await opened.folder.device('');
      const inner = await opened.folder.device(part);
      return outer !== undefined && outer === inner;
    } finally {
      await opened.folder.close();
    }
  }

  /** `git status --porcelain -z` as entries; `undefined` when git could not say. */
  private async status(
    base: HeldRoot,
    run: CopyRun,
  ): Promise<readonly { readonly code: string; readonly name: string }[] | undefined> {
    const done = await this.kernel.spawn.run('git', ['status', '--porcelain=v1', '-z', '--no-renames'], {
      cwd: base.policyCwd,
      env: run.env,
      timeout: SHORT,
      signal: run.signal,
    });
    if (done.exitCode !== 0) return undefined;
    // Our own part folder and a Mac's note are not the repository's business: they are never "in the way".
    return done.stdout
      .split('\0')
      .filter(text => text.length > 3)
      .map(text => ({ code: text.slice(0, 2), name: text.slice(3) }))
      .filter(entry => !(entry.code === '??' && (entry.name.startsWith(PART_PREFIX) || entry.name === '.DS_Store')));
  }
}
