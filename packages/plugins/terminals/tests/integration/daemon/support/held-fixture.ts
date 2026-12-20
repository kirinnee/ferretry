import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defineState, type Clock, type FerretId } from '@ferretry/kernel/contract';
import type { Duration } from '@ferretry/std';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import type { ProcessProof } from '../../../../daemon/adapters/held-pipes/held-child.ts';
import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import { processIncarnationFor } from '../../../../daemon/adapters/session/processes/process-incarnation.ts';
import { HELD_PIPE_LIMITS, type HeldPipe, type HeldPipeLimits } from '../../../../contract/held-pipes.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { stopTmuxServer } from './stop-tmux-server.ts';
import { BunTmuxProcess, hostSpawn } from './host-spawn.ts';

const heldTree = defineState({ name: 'held-pipes', path: 'held-pipes/*', store: 'opaque', format: 1 });

/** The slice of the kernel's state port the held-pipes folder uses, over a plain folder: the same operations and shapes. */
function heldState(root: string) {
  const at = (name: string): string => join(root, 'held-pipes', name);
  return {
    write: async (_def: unknown, value: unknown, name?: string) => {
      await mkdir(dirname(at(name ?? '')), { recursive: true });
      await writeFile(at(name ?? ''), value as string);
    },
    pathOf: (_def: unknown, name?: string) => at(name ?? ''),
    remove: async (_def: unknown, name?: string) => await rm(at(name ?? ''), { force: true }),
    removeEmptyDirectory: async (_def: unknown, name: string) => await rmdir(at(name)),
    createPrivateDirectory: async (_def: unknown, name: string) => {
      await mkdir(dirname(at(name)), { recursive: true });
      await mkdir(at(name), { mode: 0o700 });
    },
  };
}

/** Real timers, as the kernel's clock gives them. */
export const realClock = {
  now: () => new Date().toISOString(),
  nowMs: () => Date.now(),
  after: (delay: Duration, fn: () => void) => {
    const handle = setTimeout(fn, Number(delay));
    return () => clearTimeout(handle);
  },
  every: (interval: Duration, fn: () => void) => {
    const handle = setInterval(fn, Number(interval));
    return () => clearInterval(handle);
  },
  sleep: async (delay: Duration, signal?: AbortSignal) => {
    await new Promise<void>((resolve, reject) => {
      const handle = setTimeout(resolve, Number(delay));
      signal?.addEventListener('abort', () => {
        clearTimeout(handle);
        reject(new Error('aborted'));
      });
    });
  },
} as unknown as Clock;

const incarnation = processIncarnationFor('linux');
export const hostProof: ProcessProof = new HostProcessProof(incarnation, (pid, signal) => process.kill(pid, signal));

export const ECHO_CHILD = join(import.meta.dir, '..', 'fixtures', 'echo-child.ts');

export interface Held {
  readonly root: string;
  readonly ferret: FerretId;
  readonly pipes: HeldPipes;
  readonly files: HeldFiles;
  readonly socket: string;
  command(): readonly [string, ...string[]];
  cleanup(): Promise<void>;
}

/** A real tmux server on a private socket, a real folder, and the real writer and reader programs. */
export async function heldWorld(
  limits: Partial<HeldPipeLimits> = {},
  options: { tmux?: TmuxCommandPort; proof?: ProcessProof } = {},
): Promise<Held> {
  const root = await mkdtemp(join(tmpdir(), 'fy-held-'));
  const socket = join(root, 'tmux.sock');
  const files = new HeldFiles(heldState(root) as never, heldTree, hostSpawn);
  const tmux = options.tmux ?? new BunTmuxProcess('tmux', socket);
  const pipes = new HeldPipes(hostSpawn, realClock, tmux, files, options.proof ?? hostProof, true, {
    ...HELD_PIPE_LIMITS,
    watchEveryMs: 20,
    ...limits,
  });
  const ferret = `held${Math.random().toString(36).slice(2, 8)}` as FerretId;
  return {
    root,
    ferret,
    pipes,
    files,
    socket,
    command: () => [process.execPath, ECHO_CHILD],
    cleanup: async () => {
      await stopTmuxServer('tmux', socket).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** A queue of the lines a held child's stdout produced, read as they come. */
export class Lines {
  readonly lines: string[] = [];
  readonly done: Promise<void>;
  constructor(pipe: HeldPipe) {
    const reader = pipe.stdout.getReader();
    const decoder = new TextDecoder();
    this.done = (async () => {
      for (;;) {
        const read = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (read.done) return;
        for (const line of decoder.decode(read.value).split('\n')) if (line !== '') this.lines.push(line);
      }
    })();
  }
}
