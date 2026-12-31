import { MAX_COMMAND_BYTES, type PushScan, type RefChange, scanPushCommands } from '../push-commands.ts';

/** What the helper needs besides the program: the refs a push must not change, and where git's bytes and the refusal go. */
export interface GitSshOptions {
  /** Full ref names (`refs/heads/main`) a push may not change. Absent: the streams go straight through, as before. */
  readonly protect?: readonly string[];
  /** Asks whether one protected change may go now; answers the refusal sentence, or `undefined` for yes. Absent: never. */
  readonly ask?: (change: RefChange) => Promise<string | undefined>;
  /**
   * The sentence to print for a push that changes or deletes an existing ref: set while the default branch is unknown, when
   * a push may only create branches. Absent: no such rule.
   */
  readonly createOnly?: string;
  /** What git writes to the helper (its stdin). */
  readonly input?: ReadableStream<Uint8Array>;
  /** Where the refusal sentence is written. */
  readonly err?: (text: string) => void;
}

const refusalOf = (ref: string | undefined): string =>
  ref === undefined
    ? 'Refused: Ferretry could not read which branches this push changes, so nothing was sent. Push a branch and open a pull request.\n'
    : `Refused: ${ref.replace(/^refs\/heads\//u, '')} is the default branch, and only a lead pushes to it, where the project does not say "Ask me first". Push a branch and open a pull request.\n`;

/**
 * Runs the pinned ssh. A plain call (a fetch, or a push the ferret may make) lets the streams go directly between git and
 * SSH; never buffer a pack in fy or the daemon.
 *
 * A push the daemon marked `protect` (or `createOnly`) is held at its FIRST bytes: git sends the command list (which refs
 * change) before the pack, and those bytes are read here, checked, and only then given to ssh. A push that names a protected
 * ref the daemon does not allow is ended with nothing sent, so the remote never sees it; one that names none is replayed from
 * the start and then streamed
 * through unread. At most {@link MAX_COMMAND_BYTES} are held; the pack is never buffered.
 */
export const runGitSsh = async (
  program: string,
  argv: readonly string[],
  options: GitSshOptions = {},
): Promise<number> => {
  if (options.protect === undefined && options.createOnly === undefined)
    return await Bun.spawn([program, ...argv], { stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited;
  const protect = new Set(options.protect ?? []);
  const createOnly = options.createOnly;
  /** The command list, once every protected change in it has been allowed; a refusal ends the scan at that change. */
  const scanned = async (held: Uint8Array): Promise<PushScan> => {
    const look = (): PushScan => scanPushCommands(held, protect, createOnly !== undefined);
    let scan = look();
    if (scan.kind !== 'refused' || scan.change === undefined || options.ask === undefined) return scan;
    // Nothing is asked until Git has FINISHED its list: a yes is spent by the ask, so an interrupted or unreadable list,
    // which sends no push, asks nothing.
    const whole = scanPushCommands(held, new Set(), createOnly !== undefined);
    if (whole.kind !== 'clear') return whole;
    while (scan.kind === 'refused' && scan.change !== undefined && options.ask !== undefined) {
      const { change } = scan;
      const no = await options.ask(change).catch(() => refusalOf(change.ref));
      if (no !== undefined) {
        said = `${no}\n`;
        return scan;
      }
      protect.delete(change.ref);
      scan = look();
    }
    return scan;
  };
  let said: string | undefined;
  const say = options.err ?? ((text: string) => void process.stderr.write(text));
  const child = Bun.spawn([program, ...argv], { stdin: 'pipe', stdout: 'inherit', stderr: 'inherit' });
  const reader = (options.input ?? Bun.stdin.stream()).getReader();
  let refusal: string | undefined;
  const pump = async (): Promise<void> => {
    let held = new Uint8Array(0);
    let decided = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (decided) {
        child.stdin.write(value);
        await child.stdin.flush();
        continue;
      }
      const joined = new Uint8Array(held.length + value.length);
      joined.set(held);
      joined.set(value, held.length);
      held = joined;
      const scan = await scanned(held);
      if (scan.kind === 'more') continue;
      if (scan.kind === 'refused') {
        refusal =
          said ??
          (scan.existing === true && createOnly !== undefined ? `${createOnly}\n` : refusalOf(scan.change?.ref));
        return;
      }
      decided = true;
      child.stdin.write(held);
      await child.stdin.flush();
    }
  };
  // The child ending first (a refused login, a host key) ends the wait on git; ssh closing its stdin is not an error here.
  const outcome = await Promise.race([
    pump().then(
      () => 'pumped' as const,
      () => 'broken' as const,
    ),
    child.exited.then(() => 'exited' as const),
  ]);
  if (outcome === 'exited') {
    await reader.cancel().catch(() => undefined);
    return await child.exited;
  }
  if (refusal !== undefined) {
    child.kill();
    await child.exited;
    say(refusal);
    return 1;
  }
  // Git closed its side (the push is complete, or it failed part-way): end ssh's input and let it finish.
  await Promise.resolve(child.stdin.end()).catch(() => undefined);
  return await child.exited;
};
