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
import { isEmptyFolder, PART_NAME, PART_PREFIX, PLACEMENT_NAMES, STRAIGHT_PART_PREFIX } from './placement.ts';

type Kernel = Pick<KernelPorts, 'roots' | 'spawn' | 'clock'>;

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
  /** Try again: the device and inode of the `.git` that Ferretry moved; any other `.git` is not ours to write into. */
  readonly expectGit?: string;
  /** Whether `mv -T` is known (Linux). Without it the own folder is made by `mkdir` and cloned into directly. */
  readonly moveT: boolean;
  /** For "<account> refused": the login named in the sentences. */
  readonly login: string;
}

export type CopyEnd =
  | { readonly kind: 'here'; readonly path: string; readonly words: string }
  | { readonly kind: 'incomplete'; readonly path: string; readonly words: string; readonly gitId?: string }
  | { readonly kind: 'failed'; readonly words: string; readonly keyRefused?: true }
  | { readonly kind: 'cancelled'; readonly words: string };

const PART = (job: string): string => `${PART_PREFIX}${job}`;
const STRAIGHT_PART = (job: string): string => `${STRAIGHT_PART_PREFIX}${job}`;
const GIT_TIME = minutes(60);
const SHORT = seconds(60);
/** A big repository: its status, its emptying and its write may take long; none of these is the job's own signal's to cut (see `sh`). */
const LONG = minutes(30);
const NAMED = 10;

/** The first ten names and how many more there are. */
const first = (names: readonly string[], total: number = names.length): string =>
  total <= names.length ? names.join(', ') : `${names.join(', ')} and ${String(total - names.length)} more`;

/** What `git status` said, kept small: counts of ` D` and of everything else, and the first ten names of each. */
interface StatusLook {
  readonly missing: number;
  readonly other: number;
  readonly missingNames: readonly string[];
  readonly otherNames: readonly string[];
}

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
  async identity(root: HeldRoot, rel: string, file = false): Promise<string | undefined> {
    try {
      const target = await root.open(rel, file ? undefined : { wantDirectory: true });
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

  /**
   * One short child (`mkdir`, `mv`, `find`, `rmdir`) with its own time limit and NEVER the job's signal: after Cancel the kernel's run() refuses to
   * start at all on an aborted signal, so the cleaning that Cancel needs would never run (git itself ends through `git()`).
   */
  private async sh(
    root: HeldRoot,
    program: string,
    args: readonly string[],
    run: CopyRun,
    timeout = SHORT,
  ): Promise<number | null> {
    const done = await this.kernel.spawn.run(program, args, {
      cwd: root.policyCwd,
      env: run.env,
      timeout,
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
  ): Promise<{
    readonly code: number | null;
    readonly keyRefused: boolean;
    readonly hostKey: boolean;
    readonly noNet: boolean;
    readonly notFound: boolean;
  }> {
    const child = this.kernel.spawn.start('git', args, { cwd: root.policyCwd, env: run.env, timeout: GIT_TIME });
    let keyRefused = false;
    let hostKey = false;
    let noNet = false;
    let notFound = false;
    let tail = '';
    const read = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (chunk.done) return;
        tail = (tail + decoder.decode(chunk.value, { stream: true })).slice(-2000);
        if (/permission denied \(publickey/iu.test(tail)) keyRefused = true;
        if (/host key verification failed/iu.test(tail)) hostKey = true;
        // "Could not read from remote repository" follows EVERY broken ssh and means nothing alone: only GitHub's own words say "no access".
        if (
          /connection timed out|connection refused|could not resolve hostname|network is unreachable|no route to host|temporary failure in name resolution/iu.test(
            tail,
          )
        )
          noNet = true;
        if (/repository not found/iu.test(tail)) notFound = true;
        if (percent) {
          const found = [...tail.matchAll(/Receiving objects:\s+(\d{1,3})%/gu)].at(-1);
          if (found?.[1] !== undefined) run.progress(Math.min(100, Number(found[1])));
        }
      }
    };
    let callOff: (() => void) | undefined;
    const onAbort = (): void => {
      child.kill('SIGTERM');
      callOff = this.kernel.clock.after(seconds(10), () => child.kill('SIGKILL'));
    };
    if (run.signal.aborted) onAbort();
    run.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const [code] = await Promise.all([child.exited, read(child.stdout), read(child.stderr)]);
      return { code, keyRefused, hostKey, noNet, notFound };
    } finally {
      run.signal.removeEventListener('abort', onAbort);
      // git ended by itself: the late SIGKILL is called off, so it never fires at a process that is gone.
      callOff?.();
    }
  }

  /**
   * A copy that ended "here" takes away the EMPTY part folders of earlier, cut-short copies that lie beside its repository (their git
   * cleaned them out when it ended): else every restart reads "cut short" for a whole copy. `rmdir` takes only an empty folder, so nothing
   * of a person can go, and a part folder that still holds something stays and is named by the restart look.
   */
  async #oldParts(base: HeldRoot, run: CopyRun, straight: boolean): Promise<void> {
    const found = await this.names(run).catch(() => undefined);
    // An own-folder copy never takes a `.fy-copy-in-…` part: that is the mark of a straight copy that may really be cut short.
    for (const name of found ?? [])
      if (PART_NAME.test(name) && (straight || !name.startsWith(STRAIGHT_PART_PREFIX)))
        await this.sh(base, 'rmdir', ['--', name], run).catch(() => null);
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
    if (
      (await this.sh(held.root, 'find', ['.', '-xdev', '-mindepth', '1', '-delete'], run, LONG).catch(() => null)) !== 0
    )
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
      // The FINAL folder is judged too (a repository called `.ssh` or `.github` must not make a folder the gate refuses): before anything is made.
      if ((await run.verdict(place)) !== undefined)
        return { kind: 'failed', words: 'That folder holds keys or sign-ins, so nothing is copied into it.' };
      if ((await this.lookup(run, run.name)) !== 'missing')
        return { kind: 'failed', words: `A folder called ${run.name} is there already, so nothing was copied.` };
      // A `.git` that came into the folder since the placement (a straight copy that finished meanwhile): the project is a repository now, and a second one would lie in it.
      if ((await this.lookup(run, '.git')) !== 'missing')
        return { kind: 'failed', words: 'This project is itself a repository, so nothing is copied into it.' };
      held = await this.makePart(base, run, part);
      if (held === undefined) return await this.noPart(base, run, part);
      const cloned = await this.git(
        held.root,
        ['clone', '--progress', '--no-template', '--', run.address, '.'],
        run,
        true,
      );
      if (run.signal.aborted) return await this.ended(base, held, run, part, 'cancelled');
      if (cloned.code !== 0) return await this.ended(base, held, run, part, 'failed', cloned);
      const hereWords = `${GIT_COPY_WORDS.here}${await this.lfsNote(held.root, run)}`;
      if (!run.moveT) {
        await held.root.close();
        return { kind: 'here', path: place, words: hereWords };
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
        // Copies run one at a time: an empty part folder of an earlier, cut-short copy is nobody's now and goes (rmdir takes only an empty one).
        await this.#oldParts(base, run, false);
        return { kind: 'here', path: place, words: hereWords };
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
    git?: {
      readonly keyRefused: boolean;
      readonly hostKey?: boolean;
      readonly noNet?: boolean;
      readonly notFound: boolean;
    },
    why?: string,
  ): Promise<CopyEnd> {
    const gone = await this.discard(base, held, run, part);
    const place = `${run.base === '/' ? '' : run.base}/${part}`;
    const left = gone ? '' : ` ${GIT_COPY_WORDS.leftover(place)}`;
    if (kind === 'cancelled') return { kind: 'cancelled', words: `${GIT_COPY_WORDS.cancelled}${left}` };
    if (git?.hostKey === true)
      return { kind: 'failed', words: `GitHub's host key could not be checked, so nothing was copied.${left}` };
    if (git?.keyRefused === true)
      return {
        kind: 'failed',
        keyRefused: true,
        words: `GitHub did not accept the key for @${run.login}, so nothing was copied.${left}`,
      };
    if (git?.noNet === true)
      return { kind: 'failed', words: `This computer could not reach GitHub over ssh, so nothing was copied.${left}` };
    const reason =
      why ??
      (git?.notFound === true
        ? `GitHub did not give @${run.login} this repository.`
        : 'The copy did not finish. Check the connection and try again.');
    return { kind: 'failed', words: `${reason}${left}` };
  }

  /** STRAIGHT IN: see the file's head. Only on Linux, only into an empty folder, only one repository. */
  async straightIn(run: CopyRun): Promise<CopyEnd> {
    const part = STRAIGHT_PART(run.job);
    const place = run.base;
    let base: HeldRoot | undefined;
    let held: Held | undefined;
    let moved = false;
    let movedId: string | undefined;
    try {
      base = await this.hold(run.base, run.verdict);
      if (base === undefined)
        return { kind: 'failed', words: 'The folder is not there any more, or is not allowed, so nothing was copied.' };
      const before = await this.names(run);
      if (before === undefined || !isEmptyFolder(before) || before.includes('.git'))
        return { kind: 'failed', words: 'The folder is not empty any more, so nothing was copied.' };
      held = await this.makePart(base, run, part);
      if (held === undefined) return await this.noPart(base, run, part);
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
      // From here nothing is deleted and nothing is replaced, and whatever stops us says what lies there.
      moved = true;
      movedId = gitId;
      let left = await this.marks(base);
      const head = await this.git(base, ['rev-parse', '--verify', '-q', 'HEAD'], run);
      if (head.code === 1 && !run.signal.aborted) {
        await held.root.close();
        held = undefined;
        await this.sh(base, 'rmdir', ['--', part], run).catch(() => null);
        await this.#oldParts(base, run, true);
        return { kind: 'here', path: place, words: `${GIT_COPY_WORDS.here} It is empty.` };
      }
      if (head.code !== 0)
        return await this.backOut(
          base,
          held,
          run,
          part,
          gitId,
          left,
          run.signal.aborted ? undefined : 'git could not look at the repository.',
        );
      const read = await this.git(base, ['read-tree', 'HEAD'], run);
      // Our own write of the index is taken as it is BEFORE the look at Cancel, else a Cancel at this moment reads as a write by somebody else.
      if (read.code === 0) left = await this.marks(base);
      if (run.signal.aborted || read.code !== 0)
        return await this.backOut(
          base,
          held,
          run,
          part,
          gitId,
          left,
          run.signal.aborted ? undefined : 'git could not read the repository.',
        );
      left = await this.marks(base);
      const plan = await this.status(base, run);
      if (plan === undefined)
        return await this.backOut(base, held, run, part, gitId, left, 'git could not look at the folder.');
      if (plan.other > 0)
        return await this.backOut(
          base,
          held,
          run,
          part,
          gitId,
          left,
          `These stood in the way: ${first(plan.otherNames, plan.other)}. Nothing was written and the folder is as it was.`,
        );
      await this.git(base, ['checkout-index', '-a', '-u'], run);
      // The empty part goes AFTER the write: a restart in the last step then finds it beside a `.git` and says so.
      await held.root.close();
      held = undefined;
      await this.sh(base, 'rmdir', ['--', part], run).catch(() => null);
      const ended = this.#own(await this.settle(base, run, place, run.signal.aborted), movedId);
      if (ended.kind === 'here') await this.#oldParts(base, run, true);
      return ended;
    } catch {
      return moved
        ? {
            kind: 'incomplete',
            ...(movedId === undefined ? {} : { gitId: movedId }),
            path: place,
            words: `${GIT_COPY_WORDS.incomplete} Something stopped the copy after the repository's .git was moved into the folder; nothing was deleted. Try again goes on there.`,
          }
        : { kind: 'failed', words: 'The copy could not be done.' };
    } finally {
      await held?.root.close().catch(() => undefined);
      await base?.close().catch(() => undefined);
    }
  }

  /** An incomplete end remembers the `.git` it moved, for Try again. */
  #own(end: CopyEnd, gitId: string | undefined): CopyEnd {
    return end.kind === 'incomplete' && gitId !== undefined ? { ...end, gitId } : end;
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
      const there = await this.identity(base, '.git');
      if (there === undefined)
        return { kind: 'failed', words: 'The repository in the folder is not there any more, so nothing was written.' };
      if (run.expectGit === undefined || there !== run.expectGit)
        return {
          kind: 'failed',
          words: 'The repository in the folder is not the one Ferretry copied, so nothing was written.',
        };
      const gitId = there;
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
          gitId,
          words: `${GIT_COPY_WORDS.incomplete} A lock file of git is left in .git. It is safe to remove .git/index.lock when no git is running; then Try again.`,
        };
      const head = await this.git(base, ['rev-parse', '--verify', '-q', 'HEAD'], run);
      // Only git's own answer "no commit" (exit 1, not cancelled) is an empty repository; a stop of any other kind is not.
      if (head.code === 1 && !run.signal.aborted)
        return { kind: 'here', path: run.base, words: `${GIT_COPY_WORDS.here} It is empty.` };
      if (head.code !== 0)
        return {
          kind: 'incomplete',
          path: run.base,
          gitId,
          words: `${GIT_COPY_WORDS.incomplete} git could not look at the repository.`,
        };
      // An index that is there is taken as it is (a staged change is the person's); read-tree only builds one that is missing.
      const hasIndex = await base.open('.git/index').then(
        async target => {
          await target.close();
          return true;
        },
        () => false,
      );
      if (!hasIndex) {
        const read = await this.git(base, ['read-tree', 'HEAD'], run);
        if (read.code !== 0)
          return {
            kind: 'incomplete',
            path: run.base,
            gitId,
            words: `${GIT_COPY_WORDS.incomplete} git could not read the repository.`,
          };
      }
      await this.git(base, ['checkout-index', '-a', '-u'], run);
      return this.#own(await this.settle(base, run, run.base, run.signal.aborted), gitId);
    } catch {
      return { kind: 'failed', words: 'The copy could not be done.' };
    } finally {
      await base?.close().catch(() => undefined);
    }
  }

  /** The repository keeps large files with git-lfs (its committed top-level .gitattributes says so): said after a good end. Never an error. */
  private async lfsNote(root: HeldRoot, run: CopyRun): Promise<string> {
    const found = await this.git(root, ['grep', '-q', '-e', 'filter=lfs', 'HEAD', '--', '.gitattributes'], run).catch(
      () => undefined,
    );
    return found?.code === 0 ? ` ${GIT_COPY_WORDS.lfs}` : '';
  }

  /** After the write: `git status` is the verdict, never the exit code alone. Nothing is deleted whatever it says. */
  private async settle(base: HeldRoot, run: CopyRun, place: string, cancelled: boolean): Promise<CopyEnd> {
    const after = await this.status(base, run);
    if (after === undefined)
      return {
        kind: 'incomplete',
        path: place,
        words: `${GIT_COPY_WORDS.incomplete} git could not look at the folder.`,
      };
    if (after.missing === 0 && after.other === 0)
      return { kind: 'here', path: place, words: `${GIT_COPY_WORDS.here}${await this.lfsNote(base, run)}` };
    const parts: string[] = [GIT_COPY_WORDS.incomplete];
    if (after.missing > 0) parts.push(`Missing: ${first(after.missingNames, after.missing)}.`);
    if (after.other > 0) parts.push(`Not as in the repository: ${first(after.otherNames, after.other)}.`);
    if (cancelled) parts.unshift(GIT_COPY_WORDS.cancelled);
    return { kind: 'incomplete', path: place, words: parts.join(' ') };
  }

  /**
   * `.git` goes back into the part by the same move and the folder is as it was; the part may then be taken away. Only when the `.git` there is
   * the very folder that was moved (device + inode); any other is left as it is, with the words saying so.
   */
  private async backOut(
    base: HeldRoot,
    held: Held,
    run: CopyRun,
    part: string,
    gitId: string,
    left: string,
    why: string | undefined,
  ): Promise<CopyEnd> {
    if ((await this.identity(base, '.git')) !== gitId || (await this.marks(base)) !== left)
      return {
        kind: 'failed',
        words: `${why ?? 'It was stopped.'} The .git in the folder is not the one Ferretry moved there, or something wrote in it since, so nothing was changed or deleted: everything lies where it is.`,
      };
    await this.sh(base, 'mv', ['-T', '-n', '--', '.git', `${part}/.git`], run).catch(() => null);
    const back =
      (await this.identity(held.root, '.git')) === gitId && (await this.identity(base, '.git')) === undefined;
    if (!back)
      return {
        kind: 'failed',
        words: `${why ?? 'It was stopped.'} The repository's .git could not be put back: it stays in the folder, nothing was deleted.`,
      };
    return await this.ended(base, held, run, part, run.signal.aborted ? 'cancelled' : 'failed', undefined, why);
  }

  /** Which `.git/HEAD` and `.git/index` files lie there (git replaces both by a rename when it writes, so a new write is a new identity). */
  private async marks(root: HeldRoot): Promise<string> {
    return `${String(await this.identity(root, '.git/HEAD', true))}|${String(await this.identity(root, '.git/index', true))}`;
  }

  /** The part folder could not be made or held: if `mkdir` did make it, an empty folder is left and is NAMED (never deleted unseen). */
  private async noPart(base: HeldRoot, run: CopyRun, part: string): Promise<CopyEnd> {
    const base0 = run.base === '/' ? '' : run.base;
    const left =
      (await this.identity(base, part)) === undefined
        ? ''
        : ` An empty folder ${base0}/${part} was left; Ferretry did not remove it.`;
    return { kind: 'failed', words: `The folder for the copy could not be made, so nothing was copied.${left}` };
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

  /**
   * `git status` read as a STREAM: of a repository of any size only the count of deleted files (` D`, what a copy that has not written yet looks
   * like) and the first ten names of each kind are kept. It never holds the job's signal and has a long time limit of its own: after Cancel it is
   * asked all the same. `undefined` when git could not say.
   */
  private async status(base: HeldRoot, run: CopyRun): Promise<StatusLook | undefined> {
    const child = this.kernel.spawn.start('git', ['status', '--porcelain=v1', '-z', '--no-renames'], {
      cwd: base.policyCwd,
      env: run.env,
      timeout: LONG,
    });
    const look = { missing: 0, other: 0, missingNames: [] as string[], otherNames: [] as string[] };
    const take = (entry: string): void => {
      if (entry.length <= 3) return;
      const code = entry.slice(0, 2);
      const name = entry.slice(3);
      // Our own part folder and a Mac's note are not the repository's business: they are never "in the way".
      if (code === '??' && (name.startsWith(PART_PREFIX) || name === '.DS_Store')) return;
      const kind = code === ' D' ? 'missing' : 'other';
      look[kind] += 1;
      const names = kind === 'missing' ? look.missingNames : look.otherNames;
      if (names.length < NAMED) names.push(name);
    };
    const reading = (async (): Promise<void> => {
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let rest = '';
      for (;;) {
        const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (chunk.done) break;
        const pieces = (rest + decoder.decode(chunk.value, { stream: true })).split('\0');
        rest = pieces.pop() ?? '';
        for (const piece of pieces) take(piece);
      }
      take(rest);
    })();
    const draining = (async (): Promise<void> => {
      const reader = child.stderr.getReader();
      while (!(await reader.read().catch(() => ({ done: true }))).done) {
        /* nothing of git's own words is kept */
      }
    })();
    const [code] = await Promise.all([child.exited, reading, draining]);
    return code === 0 ? look : undefined;
  }
}
