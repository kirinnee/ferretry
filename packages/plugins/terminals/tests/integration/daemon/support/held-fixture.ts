import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fenced } from '@ferretry/core-ferrets/contract/testing';
import { bunSpawn } from '@ferretry/kernel/host';
import {
  defineState,
  type ChildEnvironment,
  type ChildEnvironmentOpener,
  type Clock,
  type FerretId,
} from '@ferretry/kernel/contract';
import { createStatePort } from '../../../../../../core/kernel/host/state/state-port.ts';
import { createNodeHostFs } from '../../../../../../core/kernel/host/state/host-fs.ts';
import type { Duration } from '@ferretry/std';
import { HeldFiles } from '../../../../daemon/adapters/held-pipes/files.ts';
import type { ProcessProof } from '../../../../daemon/adapters/held-pipes/held-child.ts';
import { HostProcessProof } from '../../../../daemon/adapters/held-pipes/process-proof.ts';
import { HeldPipes, type HeldPipesDeps } from '../../../../daemon/adapters/held-pipes/service.ts';
import { TmuxServerLauncher, type ServerLauncher } from '../../../../daemon/adapters/tmux/server-launch.ts';
import {
  HELD_PIPE_LIMITS,
  type HeldPipe,
  type HeldPipeLaunch,
  type HeldPipeLimits,
  type HeldPipeRecord,
} from '../../../../contract/held-pipes.ts';
import type { TmuxCommandPort } from '../../../../daemon/lib/tmux/contracts.ts';
import { stopTmuxServer } from './stop-tmux-server.ts';
import { BunTmuxProcess } from './host-spawn.ts';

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
const ECHO_CHILD = join(import.meta.dir, '..', 'fixtures', 'echo-child.ts');

const opened = new WeakMap<object, Record<string, string>>();
const opener: ChildEnvironmentOpener = { open: env => opened.get(env as object), searchPathOf: () => undefined };
/** A ferret's environment as the Vault hands it over: a handle that opens to these values only inside the spawn adapter. */
export function heldEnv(entries: Record<string, string> = {}): ChildEnvironment {
  const handle = Object.freeze({ names: Object.keys(entries) });
  opened.set(handle, entries);
  return handle as unknown as ChildEnvironment;
}
/** The host's spawn with {@link heldEnv} handles opened inside it, as the kernel's adapter opens a Vault handle. */
export const envSpawn = bunSpawn(process.env as Record<string, string>, () => opener);

export interface Held {
  readonly root: string;
  readonly ferret: FerretId;
  readonly pipes: HeldPipes;
  readonly files: HeldFiles;
  readonly socket: string;
  readonly deps: HeldPipesDeps;
  folder(generation: string): string;
  command(): readonly [string, ...string[]];
  /** A whole launch of this world's ferret: the work folder, the agent, an empty environment. */
  spec(command?: readonly [string, ...string[]], over?: Partial<HeldPipeLaunch>): HeldPipeLaunch;
  /** Another service over the same files, tmux and launcher (a "new daemon"), with some parts replaced. */
  service(over?: Partial<HeldPipesDeps>): HeldPipes;
  cleanup(): Promise<void>;
}
export interface HeldOptions {
  readonly tmux?: TmuxCommandPort;
  readonly proof?: ProcessProof;
  readonly launcher?: ServerLauncher;
  readonly punch?: HeldPipesDeps['punch'];
  readonly signals?: HeldPipesDeps['signals'];
  readonly which?: HeldPipesDeps['which'];
}
export async function heldWorld(limits: Partial<HeldPipeLimits> = {}, options: HeldOptions = {}): Promise<Held> {
  const home = await mkdtemp(join(tmpdir(), 'fy-held-'));
  const root = join(home, 'state', 'terminals');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const socket = join(home, 'tmux.sock');
  const state = createStatePort({ home, pluginId: 'terminals', files: [heldTree], fs: createNodeHostFs() });
  const files = new HeldFiles(state, heldTree, envSpawn);
  const tmux = options.tmux ?? new BunTmuxProcess('tmux', socket);
  const deps: HeldPipesDeps = {
    clock: realClock,
    tmux,
    launcher:
      options.launcher ??
      new TmuxServerLauncher({
        tmux,
        spawn: envSpawn,
        socketPath: socket,
        locate: async name => Bun.which(name) ?? undefined,
      }),
    files,
    proof: options.proof ?? hostProof,
    supported: true,
    limits: { ...HELD_PIPE_LIMITS, watchEveryMs: 20, ...limits },
    which: options.which ?? (async name => Bun.which(name) ?? undefined),
    tool: async name => {
      const late = process.env['FY_TRIAL_LATE'] ?? '0';
      const real = Bun.which(name) ?? undefined;
      if (name !== 'sh' || late === '0' || real === undefined) return real;
      const slow = join(home, 'late-sh');
      await writeFile(slow, `#!${real}\nsleep ${late}\nexec ${real} "$@"\n`, { mode: 0o755 });
      return slow;
    },
    ...(options.punch === undefined ? {} : { punch: options.punch }),
    ...(options.signals === undefined ? {} : { signals: options.signals }),
  };
  const ferret = `held${Math.random().toString(36).slice(2, 8)}` as FerretId;
  const command = (): readonly [string, ...string[]] => [process.execPath, ECHO_CHILD];
  return {
    root,
    ferret,
    pipes: new HeldPipes(deps),
    files,
    socket,
    deps,
    folder: generation => join(root, 'held-pipes', ferret, generation),
    command,
    spec: (agent = command() as [string, ...string[]], over = {}) => ({
      ferret,
      cwd: fenced(root),
      command: agent,
      env: heldEnv(),
      ...over,
    }),
    service: (over = {}) => new HeldPipes({ ...deps, ...over }),
    cleanup: async () => {
      await stopTmuxServer('tmux', socket).catch(() => undefined);
      await rm(home, { recursive: true, force: true });
    },
  };
}
export async function reattached(w: Held, generation: string, offset: number): Promise<HeldPipe> {
  const result = await w.pipes.reattach(w.ferret, { generation, offset });
  if (!result.ok || result.value?.kind !== 'held') throw new Error('no held generation');
  return result.value;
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
