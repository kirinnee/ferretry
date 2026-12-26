import type { Clock } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import type {
  HeldDetach,
  HeldPipe,
  HeldPipeEnd,
  HeldPipeLimits,
  HeldPipeRecord,
} from '../../../contract/held-pipes.ts';
import { HELD_FILES } from '../../lib/held-pipes/launch-line.ts';
import type { HeldEraser, HeldFiles } from './files.ts';
import { Follower, type HeldOutput } from './follower.ts';
import { endGeneration } from './stop-generation.ts';
import type { PunchHole } from './punch-hole.ts';
import { type HeldWriter, WriterRefused } from './writer.ts';

export interface ProcessProof {
  startOf(pid: number): Promise<number | undefined>;
  gone(pid: number, start: number): Promise<boolean>;
  /** Live, the very process that started at `start`, and leader of its own process group (its group number is its pid). */
  leadsGroup(pid: number, start: number): Promise<boolean>;
}
export interface HeldChildDeps {
  readonly clock: Clock;
  readonly files: HeldFiles;
  readonly proof: ProcessProof;
  readonly limits: HeldPipeLimits;
  /** The hole-maker, asked for only when an erase happens (a host that cannot hold pipes never loads it). */
  readonly punch: () => PunchHole;
  readonly paneAlive: () => Promise<boolean>;
  /** Tmux has proved the holder's pane is not there (an unreadable answer is not proof). */
  readonly paneAbsent: () => Promise<boolean>;
  readonly endPane: () => Promise<void>;
  /** The holder is gone and the agent lives: the daemon proves the leader and ends its group (TERM, grace, KILL). */
  readonly endLeader: () => Promise<void>;
}

/** Output remains available after normal exit, and is never read until the durable sink requests a record. */
export class HeldChild implements HeldPipe {
  readonly kind = 'held';
  readonly stderr = new ReadableStream<Uint8Array>({ start: controller => controller.close() });
  readonly pipes: readonly number[] = [];
  readonly exited: Promise<number | null>;
  readonly ended: Promise<HeldPipeEnd>;
  readonly #follower: Follower;
  #resolve!: (end: HeldPipeEnd) => void;
  readonly #cancelWatch: () => void;
  readonly #cancelSeen: () => void;
  #eraser: HeldEraser | undefined;
  #erasing: Promise<unknown> = Promise.resolve();
  #done = false;
  #detached = false;
  #looking = false;

  constructor(
    private readonly deps: HeldChildDeps,
    private readonly name: string,
    readonly generation: string,
    readonly pid: number,
    private readonly start: number,
    offset: number,
    output: HeldOutput,
    private readonly writer: HeldWriter | undefined,
  ) {
    this.ended = new Promise(resolve => {
      this.#resolve = resolve;
    });
    this.exited = this.ended.then(end => end.status);
    this.#follower = new Follower(output, deps.clock, offset, deps.limits.maxLineBytes);
    this.#cancelWatch = deps.clock.every(milliseconds(deps.limits.watchEveryMs), () => void this.#look());
    // An attached daemon is the holder's "somebody came": touched now and every few minutes while this handle is held.
    void deps.files.touchSeen(name);
    this.#cancelSeen = deps.clock.every(milliseconds(deps.limits.seenEveryMs), () => void deps.files.touchSeen(name));
    void this.#look();
  }
  records(): AsyncIterable<HeldPipeRecord> {
    return this.#follower.records();
  }
  write(chunk: string | Uint8Array): void {
    if (this.#done || this.#detached || this.writer === undefined) throw new WriterRefused('gone');
    this.writer.send(chunk);
  }
  kill(_signal?: string): void {
    // The same way out as `stop()`: ending the pane is not enough when the holder is gone and the agent lives on.
    if (!this.#done && !this.#detached) void this.stop().catch(() => undefined);
  }
  closePipes(): void {
    /* No extra descriptors are exposed. */
  }

  erase(upTo: number): Promise<Result<void, 'beyond-read' | 'failed'>> {
    if (!Number.isSafeInteger(upTo) || upTo < 0 || upTo > this.#follower.consumed)
      return Promise.resolve(err('beyond-read'));
    // Two calls at once go one after the other: the mark and the hole of one are done before the next looks at the mark.
    const run = this.#erasing.then(() => this.#erase(upTo));
    this.#erasing = run;
    return run;
  }
  async #erase(upTo: number): Promise<Result<void, 'beyond-read' | 'failed'>> {
    try {
      // Begin with the mark ON DISK (a reattached handle starts knowing nothing) and never write a smaller one.
      if (upTo <= (await this.deps.files.erased(this.name))) return ok(undefined);
      // The mark goes down BEFORE the hole: the caller saved these bytes already, so a crash in between loses nothing, and the
      // next erase covers the rest. A saved place below the mark is answered `erased`, never read as zeros.
      await this.deps.files.markErased(this.name, upTo);
      this.#eraser ??= await this.deps.files.eraser(this.name, this.deps.punch());
      if (!this.#eraser.punch(upTo)) return err('failed');
      return ok(undefined);
    } catch {
      return err('failed');
    }
  }

  async detach(): Promise<HeldDetach> {
    if (this.#detached) return { torn: false, unsent: 0 };
    this.#detached = true;
    this.#cancelWatch();
    this.#cancelSeen();
    this.#follower.stop();
    await this.#erasing.catch(() => undefined);
    await this.#eraser?.close().catch(() => undefined);
    this.#eraser = undefined;
    return (await this.writer?.finish(this.deps.limits.detachFinishMs)) ?? { torn: false, unsent: 0 };
  }

  async stop(): Promise<Result<void, 'still-running'>> {
    await this.deps.endPane();
    this.writer?.close();
    const gone = await endGeneration({
      clock: this.deps.clock,
      limits: this.deps.limits,
      gone: async () => {
        await this.#look();
        return this.#done || (await this.deps.proof.gone(this.pid, this.start));
      },
      paneAbsent: this.deps.paneAbsent,
      endLeader: this.deps.endLeader,
    });
    if (!gone) return err('still-running');
    if (!this.#done) await this.#end((await this.deps.files.number(this.name, HELD_FILES.exit)) ?? null);
    await this.detach();
    return ok(undefined);
  }
  async #look(): Promise<void> {
    if (this.#done || this.#detached || this.#looking) return;
    this.#looking = true;
    try {
      // A stale exit file is irrelevant while this generation's process is proved live.
      if (!(await this.deps.proof.gone(this.pid, this.start))) return;
      const status = await this.deps.files.number(this.name, HELD_FILES.exit);
      if (status !== undefined) {
        await this.#end(status);
        return;
      }
      if (await this.deps.paneAlive()) return;
      await this.#end((await this.deps.files.number(this.name, HELD_FILES.exit)) ?? null);
    } finally {
      this.#looking = false;
    }
  }
  async #end(status: number | null): Promise<void> {
    if (this.#done) return;
    this.#done = true;
    this.#cancelWatch();
    this.#cancelSeen();
    this.writer?.close();
    this.#follower.finish();
    const reason = await this.deps.files.endedReason(this.name);
    this.#resolve({ status, ...(reason === undefined ? {} : { reason }) });
  }
}
