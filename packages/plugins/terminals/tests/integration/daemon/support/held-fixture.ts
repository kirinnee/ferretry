import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineState, type Clock, type FerretId } from '@ferretry/kernel/contract';
import { createStatePort } from '../../../../../../core/kernel/host/state/state-port.ts';
import { createNodeHostFs } from '../../../../../../core/kernel/host/state/host-fs.ts';
import type { Duration } from '@ferretry/std';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import type { ProcessProof } from '../../../../daemon/adapters/held-pipes/held-child.ts';
import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { HeldPipes } from '../../../../daemon/adapters/held-pipes/service.ts';
import {
  HELD_PIPE_LIMITS,
  type HeldPipe,
  type HeldPipeLimits,
  type HeldPipeRecord,
} from '../../../../contract/held-pipes.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { stopTmuxServer } from './stop-tmux-server.ts';
import { BunTmuxProcess, hostSpawn } from './host-spawn.ts';
import { waitForValue } from './wait-for.ts';

const heldTree = defineState({ name: 'held-pipes', path: 'held-pipes/*', store: 'opaque', format: 1 });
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
      const handle = setTimeout(done, Number(delay));
      function done() {
        signal?.removeEventListener('abort', abort);
        resolve();
      }
      function abort() {
        clearTimeout(handle);
        signal?.removeEventListener('abort', abort);
        reject(new Error('aborted'));
      }
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  },
} as unknown as Clock;
export const hostProof: ProcessProof = new HostProcessProof();
export const ECHO_CHILD = join(import.meta.dir, '..', 'fixtures', 'echo-child.ts');
export interface Held {
  readonly root: string;
  readonly ferret: FerretId;
  readonly pipes: HeldPipes;
  readonly files: HeldFiles;
  readonly socket: string;
  folder(generation: string): string;
  command(): readonly [string, ...string[]];
  cleanup(): Promise<void>;
}
export async function heldWorld(
  limits: Partial<HeldPipeLimits> = {},
  options: { tmux?: TmuxCommandPort; proof?: ProcessProof } = {},
): Promise<Held> {
  const home = await mkdtemp(join(tmpdir(), 'fy-held-'));
  const root = join(home, 'state', 'terminals');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const socket = join(home, 'tmux.sock');
  const state = createStatePort({ home, pluginId: 'terminals', files: [heldTree], fs: createNodeHostFs() });
  const files = new HeldFiles(state, heldTree, hostSpawn);
  const tmux = options.tmux ?? new BunTmuxProcess('tmux', socket);
  const pipes = new HeldPipes(
    hostSpawn,
    realClock,
    tmux,
    files,
    options.proof ?? hostProof,
    true,
    { ...HELD_PIPE_LIMITS, watchEveryMs: 20, ...limits },
    process.execPath,
    async name => Bun.which(name) ?? undefined,
  );
  const ferret = `held${Math.random().toString(36).slice(2, 8)}` as FerretId;
  return {
    root,
    ferret,
    pipes,
    files,
    socket,
    folder: generation => join(root, 'held-pipes', ferret, generation),
    command: () => [process.execPath, ECHO_CHILD],
    cleanup: async () => {
      await stopTmuxServer('tmux', socket).catch(() => undefined);
      await rm(home, { recursive: true, force: true });
    },
  };
}
export async function reattached(w: Held, generation: string, offset: number): Promise<HeldPipe> {
  return await waitForValue(async () => {
    const result = await w.pipes.reattach(w.ferret, generation, offset);
    if (!result.ok) return undefined;
    if (result.value === undefined) throw new Error('no held generation');
    return result.value;
  }, 'the old writer released its lock');
}
/** Test sink: each record and its offset are consumed in one synchronous step. */
export class Lines {
  readonly lines: string[] = [];
  readonly records: HeldPipeRecord[] = [];
  readonly done: Promise<void>;
  offset = 0;
  constructor(pipe: HeldPipe) {
    this.done = (async () => {
      for await (const record of pipe.records()) {
        this.records.push(record);
        if (record.kind === 'lines')
          for (const line of new TextDecoder().decode(record.bytes).split('\n')) if (line !== '') this.lines.push(line);
        this.offset = record.offset;
      }
    })();
  }
}
