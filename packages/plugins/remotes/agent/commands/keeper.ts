import { spawn } from 'node:child_process';
import { endMarked, forgetEmpty } from './child.ts';
import type { CommandProcesses } from './serve.ts';

/**
 * THE KEEPER: a second small process of this worker that does nothing while the worker lives. It holds the other end of a pipe and the
 * numbers of the process groups that run. When the worker is gone in a way it could not see coming (killed hard, out of memory), the
 * pipe closes, and the keeper ends what ran: the end of a command never depends on somebody starting the worker again.
 */

export const KEEPER_COMMAND = '__keep';
const FOLLOW_EVERY_MS = 1_000;

/**
 * The keeper's whole life (`fyw __keep <mark>`): read the groups, wait for the pipe to close, end everything, and then take away what it left on
 * the disk. `standing` looks at that as the worker goes, so a worker that has started again meanwhile keeps what is its own.
 */
export async function keep(
  own: string,
  input: AsyncIterable<Uint8Array | string>,
  standing: () => () => Promise<unknown> = () => async () => undefined,
): Promise<void> {
  const groups = new Set<number>();
  let partial = '';
  // It follows what these groups start, as the worker does: once the worker is gone, a parent may be gone too.
  const beat = setInterval(() => forgetEmpty(groups), FOLLOW_EVERY_MS);
  try {
    for await (const chunk of input) {
      partial += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
      const lines = partial.split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) {
        const group = Number(line.slice(1));
        // Never this process, never "every process" (-1) or "this group" (0): only a number the worker named.
        if (!Number.isSafeInteger(group) || group <= 1 || group === process.pid) continue;
        if (line.startsWith('+')) groups.add(group);
        else if (line.startsWith('-')) groups.delete(group);
      }
    }
  } catch {
    // A pipe that broke is a pipe that closed.
  }
  clearInterval(beat);
  const clear = standing();
  await endMarked(`${own}.`, groups);
  await clear();
}

export interface Keeper {
  add(group: number): void;
  drop(group: number): void;
  /** Whether it stands. Without one nothing new is started. */
  readonly stands: boolean;
  /** The worker stops on purpose: the keeper ends what is left and goes. */
  close(): void;
}

/** Starts the keeper in a session of its own, so what ends the worker's group does not end it, and starts a new one when it dies. */
export function startKeeper(command: readonly string[], own: string, say: (line: string) => void): Keeper {
  const groups = new Set<number>();
  const [program = '', ...args] = command;
  let pipe: NodeJS.WritableStream | undefined;
  let deaths = 0;
  let closed = false;
  const begin = (): void => {
    if (closed) return;
    const child = spawn(program, [...args, KEEPER_COMMAND, own], {
      stdio: ['pipe', 'ignore', 'ignore'],
      detached: true,
    });
    child.stdin.on('error', () => undefined);
    let gone = false;
    const again = (): void => {
      if (gone || closed) return;
      gone = true;
      pipe = undefined;
      deaths += 1;
      if (deaths > 5) say('The process that would end commands if this worker died cannot be kept, so none are run.');
      else setTimeout(begin, 200 * deaths);
    };
    child.once('error', again);
    child.once('exit', again);
    child.once('spawn', () => {
      pipe = child.stdin;
      for (const group of groups) child.stdin.write(`+${group}\n`);
    });
    // It waits on the pipe; the worker does not wait on it.
    child.unref();
  };
  begin();
  return {
    add: group => {
      groups.add(group);
      pipe?.write(`+${group}\n`);
    },
    drop: group => {
      groups.delete(group);
      pipe?.write(`-${group}\n`);
    },
    get stands() {
      return pipe !== undefined;
    },
    close: () => {
      closed = true;
      const standing = new Set(groups);
      forgetEmpty(standing);
      for (const group of groups) if (!standing.has(group)) pipe?.write(`-${group}\n`);
      pipe?.end();
      pipe = undefined;
    },
  };
}

/**
 * The processes, with the keeper told of every group that begins and ends. A number the keeper holds is one it WILL end, and the system gives
 * the number of a group that is gone to somebody else one day: so it is dropped as soon as the group is gone, whatever ended it.
 */
export function kept(processes: Omit<CommandProcesses, 'ready' | 'hold'>, keeper: Keeper): CommandProcesses {
  const standing = new Set<number>();
  const dropGone = (): void => {
    const before = [...standing];
    processes.forgetEmpty(standing);
    for (const group of before) if (!standing.has(group)) keeper.drop(group);
  };
  return {
    start: async spec => await processes.start(spec),
    open: async spec => await processes.open(spec),
    ready: () => keeper.stands,
    hold: group => {
      standing.add(group);
      keeper.add(group);
    },
    end: async (prefix, groups) => {
      const all = await processes.end(prefix, groups);
      dropGone();
      return all;
    },
    left: (mark, group) => processes.left(mark, group),
    forgetEmpty: groups => {
      processes.forgetEmpty(groups);
      dropGone();
    },
  };
}
