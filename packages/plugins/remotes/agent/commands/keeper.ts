import { spawn } from 'node:child_process';
import { endMarked } from './child.ts';
import type { CommandProcesses } from './serve.ts';

/**
 * THE KEEPER: a second small process of this worker that does nothing while the worker lives. It holds the other end of a pipe and the
 * numbers of the process groups that run. When the worker is gone in a way it could not see coming (killed hard, out of memory), the
 * pipe closes, and the keeper ends what ran: the end of a command never depends on somebody starting the worker again.
 */

export const KEEPER_COMMAND = '__keep';

/** The keeper's whole life (`fyw __keep <mark>`): read the groups, wait for the pipe to close, end everything. */
export async function keep(own: string, input: AsyncIterable<Uint8Array | string>): Promise<void> {
  const groups = new Set<number>();
  let partial = '';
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
  await endMarked(`${own}.`, groups);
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
      pipe?.end();
      pipe = undefined;
    },
  };
}

/** The processes, with the keeper told of every group that begins and ends. */
export function kept(processes: CommandProcesses, keeper: Keeper): CommandProcesses {
  return {
    start: async spec => {
      if (!keeper.stands)
        return {
          ok: false,
          sentence: 'The worker there is not ready to run commands yet. Try again in a few seconds.',
        };
      const started = await processes.start(spec);
      if (started.ok) keeper.add(started.child.group);
      return started;
    },
    end: async (prefix, groups) => await processes.end(prefix, groups),
    left: (mark, group) => processes.left(mark, group),
    forgetEmpty: groups => {
      const before = [...groups];
      processes.forgetEmpty(groups);
      for (const group of before) if (!groups.has(group)) keeper.drop(group);
    },
  };
}
