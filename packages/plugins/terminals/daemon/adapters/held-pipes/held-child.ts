import type { Clock } from '@ferretry/kernel/contract';
import { err, milliseconds, ok, type Result } from '@ferretry/std';
import type { HeldPipe, HeldPipeLimits, HeldPipeRecord } from '../../../contract/held-pipes.ts';
import { HELD_FILES } from '../../lib/held-pipes/launch-line.ts';
import type { HeldFiles } from './files.ts';
import { Follower, type HeldOutput } from './follower.ts';
import { type HeldWriter, WriterRefused } from './writer.ts';

export interface ProcessProof {
  startOf(pid: number): Promise<number | undefined>;
  gone(pid: number, start: number): Promise<boolean>;
}
export interface HeldChildDeps {
  readonly clock: Clock;
  readonly files: HeldFiles;
  readonly proof: ProcessProof;
  readonly limits: HeldPipeLimits;
  readonly paneAlive: () => Promise<boolean>;
  readonly endPane: () => Promise<void>;
}

/** Output remains available after normal exit, and is never read until the durable sink requests a record. */
export class HeldChild implements HeldPipe {
  readonly stderr = new ReadableStream<Uint8Array>({ start: controller => controller.close() });
  readonly pipes: readonly number[] = [];
  readonly exited: Promise<number | null>;
  readonly #follower: Follower;
  #resolve!: (status: number | null) => void;
  readonly #cancelWatch: () => void;
  #ended = false;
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
    this.exited = new Promise(resolve => {
      this.#resolve = resolve;
    });
    this.#follower = new Follower(output, deps.clock, offset, deps.limits.maxLineBytes);
    this.#cancelWatch = deps.clock.every(milliseconds(deps.limits.watchEveryMs), () => void this.#look());
    void this.#look();
  }
  records(): AsyncIterable<HeldPipeRecord> {
    return this.#follower.records();
  }
  write(chunk: string | Uint8Array): void {
    if (this.#ended || this.#detached || this.writer === undefined) throw new WriterRefused('gone');
    this.writer.send(chunk);
  }
  kill(_signal?: string): void {
    if (!this.#ended && !this.#detached) void this.deps.endPane();
  }
  closePipes(): void {
    /* No extra descriptors are exposed. */
  }
  detach(): void {
    this.#detached = true;
    this.#cancelWatch();
    this.#follower.stop();
    this.writer?.close();
  }
  async stop(): Promise<Result<void, 'still-running'>> {
    await this.deps.endPane();
    this.writer?.close();
    for (let waited = 0; waited <= this.deps.limits.stopGraceMs + 1_000; waited += 25) {
      await this.#look();
      if (this.#ended || (await this.deps.proof.gone(this.pid, this.start))) {
        if (!this.#ended) this.#end((await this.deps.files.number(this.name, HELD_FILES.exit)) ?? null);
        this.detach();
        return ok(undefined);
      }
      await this.deps.clock.sleep(milliseconds(25));
    }
    return err('still-running');
  }
  async #look(): Promise<void> {
    if (this.#ended || this.#detached || this.#looking) return;
    this.#looking = true;
    try {
      // A stale exit file is irrelevant while this generation's process is proved live.
      if (!(await this.deps.proof.gone(this.pid, this.start))) return;
      const status = await this.deps.files.number(this.name, HELD_FILES.exit);
      if (status !== undefined) {
        this.#end(status);
        return;
      }
      if (await this.deps.paneAlive()) return;
      this.#end((await this.deps.files.number(this.name, HELD_FILES.exit)) ?? null);
    } finally {
      this.#looking = false;
    }
  }
  #end(status: number | null): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#cancelWatch();
    this.writer?.close();
    this.#follower.finish();
    this.#resolve(status);
  }
}
