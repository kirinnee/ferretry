import type { FerretId, SpawnPort } from '@ferretry/kernel/contract';
import type {
  HeldDetach,
  HeldPipe,
  HeldPipeLaunch,
  HeldPipesApi,
  HeldReattached,
} from '@ferretry/plugin-terminals/contract';
import { err, ok, type Result } from '@ferretry/std';
import { realStart } from './world.ts';

interface Run {
  readonly ferret: FerretId;
  readonly generation: string;
  readonly child: ReturnType<typeof realStart>;
  out: Buffer;
  end: { status: number | null } | undefined;
}

/**
 * HELD PIPES over the fake agent: a real child process whose output is kept for ever in memory (the holder's `out.jsonl`), so a
 * second runner can read it again from any place, as a restarted daemon does. It lives as long as the test's process does.
 */
export class FakeHeldPipes implements HeldPipesApi {
  readonly supported = true;
  readonly #runs = new Map<FerretId, Run>();
  /** What `launch` answers instead of a start: `unsupported` or `no-erase` make the runner run the agent the old way. */
  refuse: 'unsupported' | 'no-erase' | undefined;
  /** A write whose text matches this is refused (the writer says busy or gone): a row for an answer that was not given. */
  failWriteMatching: RegExp | undefined;
  /** A reattach answers `unreadable` (the holder cannot be read now): the join of that ferret is not proved. */
  unreadable = false;
  #generations = 0;
  /** How many agents were started in a holder (a launch that was refused is not one). */
  launched = 0;

  constructor(private readonly start: SpawnPort['start'] = realStart) {}

  async launch(launch: HeldPipeLaunch): Promise<Result<HeldPipe, 'unsupported' | 'no-erase'>> {
    if (this.refuse !== undefined) return err(this.refuse);
    this.launched += 1;
    const [program, ...args] = launch.command;
    const child = this.start(program, args, { cwd: launch.cwd, ownGroup: true } as never);
    const run: Run = {
      ferret: launch.ferret,
      generation: `g${++this.#generations}`,
      child,
      out: Buffer.alloc(0),
      end: undefined,
    };
    this.#runs.set(launch.ferret, run);
    void (async () => {
      const reader = child.stdout.getReader();
      for (;;) {
        const read = await reader.read();
        if (read.done) return;
        run.out = Buffer.concat([run.out, read.value]);
      }
    })();
    void child.exited.then(status => {
      run.end = { status };
    });
    return ok(this.#pipe(run, 0));
  }

  async reattach(
    ferret: FerretId,
    at: 'start' | { readonly generation: string; readonly offset: number },
  ): Promise<Result<HeldReattached | undefined, 'unreadable'>> {
    if (this.unreadable) return err('unreadable');
    const run = this.#runs.get(ferret);
    if (run === undefined || (at !== 'start' && at.generation !== run.generation)) return ok(undefined);
    return ok(this.#pipe(run, at === 'start' ? 0 : at.offset));
  }

  async alive(ferret: FerretId): Promise<boolean> {
    const run = this.#runs.get(ferret);
    return run !== undefined && run.end === undefined;
  }

  /** All the agent of a ferret has written so far, whether a daemon was there or not. */
  wrote(ferret: FerretId): string {
    return this.#runs.get(ferret)?.out.toString('utf8') ?? '';
  }

  /** The agent of a ferret, ended behind the daemon's back (a restart that came after it ended). */
  endBehindBack(ferret: FerretId): void {
    this.#runs.get(ferret)?.child.kill('SIGKILL');
  }

  #pipe(run: Run, offset: number): HeldPipe {
    let detached = false;
    const ended = (async () => {
      while (run.end === undefined) await new Promise(resolve => setTimeout(resolve, 5));
      return run.end;
    })();
    return {
      kind: 'held',
      generation: run.generation,
      pid: run.child.pid,
      start: 1,
      stderr: new ReadableStream({ start: controller => controller.close() }),
      pipes: [],
      closePipes() {},
      write: chunk => {
        if (detached) throw new Error('detached');
        if (this.failWriteMatching?.test(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)))
          throw new Error('refused');
        run.child.write(chunk);
      },
      kill: signal => run.child.kill(signal),
      exited: ended.then(end => end.status),
      ended,
      async *records() {
        let at = offset;
        for (;;) {
          if (detached) return;
          const newline = run.out.indexOf(10, at);
          if (newline < 0) {
            if (run.end !== undefined && at >= run.out.length) return;
            await new Promise(resolve => setTimeout(resolve, 5));
            continue;
          }
          yield {
            kind: 'lines' as const,
            bytes: new Uint8Array(run.out.subarray(at, newline + 1)),
            offset: newline + 1,
          };
          at = newline + 1;
        }
      },
      erase: async () => ok(undefined),
      detach: async (): Promise<HeldDetach> => {
        detached = true;
        return { torn: false, unsent: 0 };
      },
      stop: async () => {
        run.child.kill('SIGKILL');
        await ended;
        return ok(undefined);
      },
    } as HeldPipe;
  }
}
