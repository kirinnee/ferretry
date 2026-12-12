import type { KernelPorts } from '@ferretry/kernel/contract';
import { minutes } from '@ferretry/std';
import type { ReportProgress } from '../features/jobs/index.ts';
import { failureSentence, parseProgressLine, ProgressLines } from '../features/jobs/progress-parse.ts';

/**
 * The transports a clone may use, handed to git itself. `ProjectCloneUrlSchema` already refuses every other one; this
 * is the same set where git enforces it, so a host git configuration that enables `ext::`, or anything git follows on
 * the way, cannot reach a transport that runs a command.
 */
const CLONE_PROTOCOLS = 'https:ssh:file';

/** A clone that has not finished by now is stopped: a stuck transfer must not hold a job for ever. */
const CLONE_LIMIT = minutes(30);

/** The most non-progress lines kept to find git's failure sentence in. */
const KEPT_LINES = 40;

/**
 * Runs `git clone --progress -- <url> <path>` and tells `progress` what git prints about it, as it prints it. git only
 * draws its progress when stderr is a terminal OR `--progress` is given, and it redraws a line with `\r`, so stderr is read as
 * a stream and split on both `\r` and `\n`. Every number reported is one git printed.
 *
 * A non-zero exit throws git's own `fatal:` sentence with the address taken out of it (the address may carry a token and
 * git echoes it); with no sentence to find, a plain one. A clone that outlives {@link CLONE_LIMIT} is killed.
 */
export async function cloneWithProgress(
  { spawn, clock }: Pick<KernelPorts, 'spawn'> & Partial<Pick<KernelPorts, 'clock'>>,
  url: string,
  path: string,
  progress?: ReportProgress,
): Promise<void> {
  const child = (() => {
    try {
      return spawn.start('git', ['clone', '--progress', '--', url, path], {
        env: { GIT_ALLOW_PROTOCOL: CLONE_PROTOCOLS },
      });
    } catch {
      // A host without git (or one the manifest refuses) is a start that failed, not a clone that ran.
      return undefined;
    }
  })();
  if (child === undefined) throw new Error('git could not be started. Is git installed?');
  // The daemon always has a clock; a caller that holds none (a test of the folder checks) simply sets no deadline.
  const stopTimer = clock?.after(CLONE_LIMIT, () => child.kill()) ?? (() => undefined);
  const kept: string[] = [];
  const lines = new ProgressLines();
  const hear = (heard: readonly string[]): void => {
    for (const line of heard) {
      const parsed = parseProgressLine(line);
      if (parsed !== undefined) progress?.(parsed);
      else if (line.trim() !== '') {
        kept.push(line);
        if (kept.length > KEPT_LINES) kept.shift();
      }
    }
  };
  try {
    const decoder = new TextDecoder();
    const reading = (async () => {
      for await (const chunk of child.stderr) hear(lines.push(decoder.decode(chunk, { stream: true })));
      hear(lines.push(decoder.decode()));
      hear(lines.finish());
    })();
    // stdout is never used, but an unread pipe can block the child.
    const draining = (async () => {
      for await (const _chunk of child.stdout) void _chunk;
    })();
    const [code] = await Promise.all([child.exited, reading, draining]);
    if (code === 0) return;
    throw new Error(
      failureSentence(kept, url) ?? 'git clone failed. Check the address and your sign-in, then try again.',
    );
  } finally {
    stopTimer();
  }
}
