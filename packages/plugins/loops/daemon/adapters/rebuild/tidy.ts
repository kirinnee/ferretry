/**
 * THE QUICK FIX: the tools a plan or the project names (a formatter, an import sorter) run by the PROGRAM in the loop's folder, as
 * the lead and inside its limits. What they change becomes a new commit on the SAME base; nothing changed answers so. No ferret
 * is asked and nothing is judged: a tool that fails stops the tidy and its last words go back to the engine.
 */
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { PlacementApi } from '@ferretry/plugin-terminals/contract';
import type { Squashed } from '../../lib/rebuild/ports.ts';
import { keepCommit, resetTo, snapshotTree, withInside, writeCommit, type GitHost, type TryGit } from './try-git.ts';
import { parseCommit, refRoot } from '../../lib/rebuild/tries.ts';

const KEEP_TAIL_BYTES = 8 * 1024;
const GRACE_MS = 1000;

export interface ToolHost extends GitHost {
  readonly placement: () => PlacementApi | undefined;
}

/** The last bytes of a stream: a log's news is at its end. */
const tailOf = (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  let kept = new Uint8Array(0);
  const done = (async () => {
    for (;;) {
      const { done: finished, value } = await reader.read();
      if (finished) return;
      const joined = new Uint8Array(kept.length + value.length);
      joined.set(kept);
      joined.set(value, kept.length);
      kept = joined.length > KEEP_TAIL_BYTES ? joined.subarray(joined.length - KEEP_TAIL_BYTES) : joined;
    }
    // a stream that fails ends the reading: what was read is what there is
  })().catch(() => undefined);
  return { done, text: (): string => new TextDecoder().decode(kept) };
};

/** One tool as the lead: inside its limits, sealed, in its own process group so a stop reaches what the tool started. */
export const runTool = async (
  host: ToolHost,
  lead: string,
  cwd: string,
  command: string,
  timeoutMs: number,
): Promise<Result<void, string>> => {
  const placement = host.placement();
  if (placement === undefined) return err('the tool was not run: the lead’s limits are not available');
  const placed = await placement.place(lead as FerretId, ['sh', '-c', command]);
  if (!placed.ok || placed.value.length === 0) return err(placed.ok ? 'the tool could not be placed' : placed.error);
  const [program, ...args] = placed.value as readonly [string, ...string[]];
  const handle = host.spawn.start(program, args, {
    cwd: cwd as never,
    sealed: true,
    forFerret: lead as FerretId,
    ownGroup: true,
  });
  const out = tailOf(handle.stdout);
  const errs = tailOf(handle.stderr);
  const kill = (signal: string): void => {
    try {
      handle.kill(signal);
    } catch {
      // already gone
    }
  };
  let timedOut = false;
  const cancels = [
    host.clock.after(milliseconds(timeoutMs), () => {
      timedOut = true;
      kill('SIGTERM');
      cancels.push(host.clock.after(milliseconds(GRACE_MS), () => kill('SIGKILL')));
    }),
  ];
  try {
    const code = await handle.exited;
    // A grandchild may hold the pipes open past the tool: give them a moment, then end the group.
    const late = Promise.withResolvers<void>();
    cancels.push(host.clock.after(milliseconds(GRACE_MS), () => late.resolve()));
    await Promise.race([Promise.all([out.done, errs.done]), late.promise]);
    kill('SIGKILL');
    if (code === 0 && !timedOut) return ok(undefined);
    const words = `${out.text()}\n${errs.text()}`.trim().slice(-2000);
    return err(
      `“${command.slice(0, 120)}” ${timedOut ? 'ran out of time' : `ended with ${String(code)}`}${words === '' ? '' : `: ${words}`}`,
    );
  } finally {
    for (const cancel of cancels) cancel();
  }
};

/**
 * Puts the folder on `sha`, runs the tools, and keeps the change as a commit on the same parents. What stood in the folder before
 * is shelved under a ref first, so a tidy that is asked for a commit other than the folder's own loses nothing.
 */
export const tidyFolder = async (input: {
  readonly host: ToolHost;
  readonly git: TryGit;
  readonly run: { readonly task: string; readonly generation: number; readonly lead: string };
  readonly sha: string;
  readonly commands: readonly string[];
  readonly message: string;
  readonly timeoutMs: number;
}): Promise<Result<Squashed, string>> => {
  const { git, host, run, sha } = input;
  const text = await git.must(['cat-file', 'commit', sha]);
  if (!text.ok) return err(`the commit ${sha.slice(0, 10)} is not in the repository`);
  const wanted = parseCommit(text.value);

  const base = wanted.parents[0] ?? sha;
  const standing = await snapshotTree(git, base);
  if (!standing.ok) return standing;
  if (standing.value.tree !== wanted.tree) {
    const shelf = await writeCommit(git, host, {
      tree: standing.value.tree,
      parents: wanted.parents,
      message: 'shelved before a tidy',
    });
    if (!shelf.ok) return shelf;
    const kept = await git.must(['update-ref', `${refRoot(run)}/shelf/${standing.value.tree}`, shelf.value]);
    if (!kept.ok) return kept;
    const back = await resetTo(git, sha);
    if (!back.ok) return back;
  }

  for (const command of input.commands) {
    const done = await runTool(host, run.lead, git.cwd, command, input.timeoutMs);
    if (!done.ok) return done;
  }

  const tidied = await snapshotTree(git, base);
  if (!tidied.ok) return tidied;
  const { tree, inside } = tidied.value;
  if (tree === wanted.tree) return ok({ kind: 'nothing-changed' });
  const made = await keepCommit(git, host, run, {
    tree,
    parents: wanted.parents,
    message: withInside(input.message, inside),
  });
  return made.ok ? ok({ kind: 'commit', sha: made.value }) : made;
};
