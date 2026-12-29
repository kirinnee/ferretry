import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Cancel, Clock } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretId, Redaction, StatePort } from '@ferretry/kernel/contract';
import {
  ACP_HIGH_SEQ,
  ACP_PENDING,
  ACP_TOOL_IDS,
  type AcpRecord,
  ACP_TRANSCRIPTS,
  MAX_RECORD_TEXT,
} from '../../contract/index.ts';
import { finishedRecord, goesOn, shownRecord } from '../lib/payload.ts';
import { maskDeepAsync, payloadMask, scopeText } from '../lib/scrub.ts';

/** How much of the end of a transcript one read takes: a turn's records are near the end. */
const TAIL_BYTES = 1024 * 1024;

/** The pauses between tries of a write that failed; the last one repeats. */
const RETRY_DELAYS_MS: readonly number[] = [250, 1_000, 4_000, 15_000, 30_000];
/** How many times one record is tried before it is given up (and said as a gap): a record the file will never take cannot block the rest for ever. */
const MAX_TRIES = 8;
/** The most a file holds back while it cannot be written: the rest is counted, not kept, and said as one gap when writes work again. */
const MAX_HELD_BYTES = 8 * 1024 * 1024;

export interface TranscriptRetry {
  /** The daemon's timer; absent: the process's own. */
  readonly after?: (ms: number, run: () => void) => Cancel;
  readonly delaysMs?: readonly number[];
  readonly maxTries?: number;
  readonly maxHeldBytes?: number;
}

/** What is said of a failed write: a code (`ENOSPC`), never the error's own words (they carry paths). */
const reasonOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{2,15}$/u.test(code) ? code : 'the write failed';
};

/** One file's records held back, in order, and what is known of why. */
interface Held {
  /** Records not yet in the file, oldest first. */
  records: AcpRecord[];
  bytes: number;
  /** Why the head record could not be written; `undefined` while writes work. */
  reason: string | undefined;
  tries: number;
  retry: Cancel | undefined;
  /** The gap record waiting in `records` for what was given up (it grows until written). */
  gap: { missing: number; bytes: number; seq?: number } | undefined;
  /** Resolves when `records` is empty. */
  drained: PromiseWithResolvers<void> | undefined;
}

const sizeOf = (record: AcpRecord): number => JSON.stringify(record).length;

/** A record whose words may be cut into several: the agent's merged messages. */
type Said = Extract<AcpRecord, { kind: 'assistant' | 'thought' }>;
const isSaid = (record: AcpRecord): record is Said => record.kind === 'assistant' || record.kind === 'thought';

/** Whether this record is the last of its message (a record that was never cut is its own last): only then is the message's number kept. */
const endsMessage = (record: AcpRecord): boolean =>
  !isSaid(record) || record.piece === undefined || record.piece.index === record.piece.of - 1;

/** Words in order, each piece within the most a record holds and none cut between the halves of a character. */
function pieces(text: string): readonly string[] {
  const out: string[] = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + MAX_RECORD_TEXT);
    if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end -= 1;
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
}

/**
 * A MASKED message as the records a file holds: one that fits is itself, a longer one is several in order, each with the
 * message's own number and its place in it (so each has an id that does not change when it is written again).
 */
function split(record: Said): readonly AcpRecord[] {
  if (record.text.length <= MAX_RECORD_TEXT) return [record];
  const parts = pieces(record.text);
  return parts.map((text, index) => ({ ...record, text, piece: { index, of: parts.length } }));
}

/**
 * The ferrets' `acp-v1` transcripts, one file per ferret and ACP session, in this plugin's own state (`0600`, in its own
 * folder). Appends to one file are made one at a time in the order they were asked, so a record never lands before the one it
 * follows. The agent's own session id is never a file name: it is digested.
 */
export class TranscriptFiles {
  readonly #chains = new Map<string, Promise<void>>();
  readonly #draining = new Map<string, Promise<void>>();
  /** Writer-created loss gaps share the accumulating counters; producer gaps keep their own reason and counts. */
  readonly #lossGaps = new WeakSet<AcpRecord>();
  readonly #held = new Map<string, Held>();
  /** Names whose records a run journal commits: every append for such a name goes through it, so the file's length is only ever moved by a step. */
  readonly #routes = new Map<string, (records: readonly AcpRecord[]) => Promise<void>>();
  #stopped = false;
  /** Retain the whole masked message behind each piece, so later masks are checked with their complete context too. */
  readonly #prepared = new WeakMap<AcpRecord, { whole: Said; index: number }>();

  constructor(
    private readonly clock: Clock,
    private readonly state: StatePort,
    private readonly redaction: Redaction,
    private readonly retry: TranscriptRetry = {},
  ) {}

  /** Why this file is not being written ("conversation log not written: <reason>" is what the ferret says), or `undefined` while it is. */
  failing(name: string): string | undefined {
    return this.#held.get(name)?.reason;
  }

  /** Whether no more tries are made: the daemon is stopping. */
  get stopped(): boolean {
    return this.#stopped;
  }

  /**
   * From now on every `append` for `name` goes to `commit` (a run journal's step with no change of the run); `undefined` ends it.
   * Without it a record written beside the journal would move the file's length and read as a torn step after a restart.
   */
  route(name: string, commit: ((records: readonly AcpRecord[]) => Promise<void>) | undefined): void {
    if (commit === undefined) this.#routes.delete(name);
    else this.#routes.set(name, commit);
  }

  /** What `failing` says for a name a journal writes: its own reason, `undefined` once a step is in. */
  setFailure(name: string, reason: string | undefined): void {
    this.#holdOf(name).reason = reason;
  }

  /**
   * The records as the file holds them: each masked whole by the kernel's Vault masker and a long message cut into records, BEFORE
   * a byte is counted or written. `undefined` when the masker cannot be used (nothing is then written: fail closed).
   */
  async prepare(records: readonly AcpRecord[]): Promise<readonly AcpRecord[] | undefined> {
    const out: AcpRecord[] = [];
    for (const record of records) {
      if (isSaid(record)) {
        const parts = await this.#prepare(record);
        if (parts === undefined) return undefined;
        out.push(...parts);
      } else {
        const masked = await this.#mask(record);
        if (masked === undefined) return undefined;
        out.push(masked);
      }
    }
    return out;
  }

  /** After a step is in the file: the highest `seq` of a whole message is kept beside it (a hint: a join reads the chat file itself). */
  async keepSeqOf(name: string, records: readonly AcpRecord[]): Promise<void> {
    let high = 0;
    for (const record of records) if ((record.seq ?? 0) > high && endsMessage(record)) high = record.seq ?? 0;
    if (high > 0) await this.keepHighSeq(name, high);
  }

  /** No more tries: what is held is let go (the daemon is stopping). */
  stop(): void {
    this.#stopped = true;
    for (const held of this.#held.values()) held.retry?.();
  }

  /** Where a file is on disk: only to name it to the Tail, which reads it. */
  fileOf(name: string): string {
    return this.state.pathOf(ACP_TRANSCRIPTS, name);
  }

  nameOf(ferret: FerretId, sessionId: string): string {
    return `${ferret}.${createHash('sha256').update(sessionId).digest('hex').slice(0, 16)}`;
  }

  /** Persist before spawn, so a crash never leaves a stored call whose salt was only in memory. A new ferret has no pairs to lose. */
  async toolIds(ferret: FerretId): Promise<{ correlate: (id: string) => string }> {
    const saved = await this.state.read(ACP_TOOL_IDS, ferret).catch(() => undefined);
    const previous = saved?.ok ? saved.value?.salt : undefined;
    const salt = previous ?? randomBytes(16).toString('hex');
    const earlier = previous === undefined ? await this.latest(ferret) : undefined;
    if (earlier !== undefined) {
      // The explanation must precede the replacement salt: a crash after the save cannot erase why old calls no longer pair.
      await this.append(earlier, [
        { v: 1, at: this.clock.now(), kind: 'gap', missing: 0, bytes: 0, reason: 'tool-ids-reset' },
      ]);
      if (this.#stopped || this.failing(earlier) !== undefined || (this.#held.get(earlier)?.records.length ?? 0) > 0)
        throw new Error('tool pairing gap could not be written');
    }
    if (previous === undefined) await this.state.write(ACP_TOOL_IDS, { salt }, ferret);
    return { correlate: id => createHmac('sha256', salt).update(id, 'utf8').digest('hex').slice(0, 32) };
  }

  /**
   * Appends `records` in order after everything already asked for this file, each passed through the kernel's Vault masker
   * (every registered secret value, not just the MCP ones the runner handed the agent) BEFORE it is written: no record
   * reaches the disk unmasked. A masker that fails writes nothing (fail closed).
   *
   * A record that cannot be written is NOT lost silently: it is held, in order, and tried again after a growing pause; until it
   * is written the file is `failing` (with the reason) and everything behind it waits. A record that is refused
   * {@link MAX_TRIES} times is given up, and what is given up (or cannot be held: the hold has a size) is said as ONE `gap`
   * record once writes work again, in the place it was missing. The returned promise never rejects.
   */
  append(name: string, records: readonly AcpRecord[]): Promise<void> {
    if (records.length === 0) return this.#chains.get(name) ?? Promise.resolve();
    const routed = this.#routes.get(name);
    if (routed !== undefined) return routed(records).catch(() => undefined);
    const held = this.#holdOf(name);
    const added = records.reduce((sum, record) => sum + sizeOf(record), 0);
    if (held.reason !== undefined && held.bytes + added > (this.retry.maxHeldBytes ?? MAX_HELD_BYTES)) {
      this.#giveUp(held, records.length, added, records[0]?.at);
      return this.#chains.get(name) ?? Promise.resolve();
    }
    held.records.push(...records);
    held.bytes += added;
    held.drained ??= Promise.withResolvers<void>();
    // A retry is already waiting for this file: it takes these records in order when it runs. An ordinary append makes no try of its
    // own (it would race the timer and start a second one).
    if (held.retry !== undefined) return this.#chains.get(name) ?? Promise.resolve();
    return this.#flush(name);
  }

  #holdOf(name: string): Held {
    let held = this.#held.get(name);
    if (held === undefined) {
      held = {
        records: [],
        bytes: 0,
        reason: undefined,
        tries: 0,
        retry: undefined,
        gap: undefined,
        drained: undefined,
      };
      this.#held.set(name, held);
    }
    return held;
  }

  /** Records given up: counted in the one gap record that waits at the end of what is held (made when the first goes). */
  #giveUp(held: Held, missing: number, bytes: number, at: string | undefined, seq = 0): void {
    if (held.gap === undefined) {
      const gap = { missing: 0, bytes: 0 };
      held.gap = gap;
      // Counted in `held.gap` until it is written (its numbers are filled in then); a later loss starts another.
      const record: AcpRecord = { v: 1, at: at ?? this.clock.now(), kind: 'gap', missing: 0, bytes: 0 };
      this.#lossGaps.add(record);
      held.records.push(record);
      held.drained ??= Promise.withResolvers<void>();
    }
    held.gap.missing += missing;
    held.gap.bytes += bytes;
    if (seq > 0) held.gap.seq = Math.max(held.gap.seq ?? 0, seq);
  }

  #flush(name: string): Promise<void> {
    const running = this.#draining.get(name);
    if (running !== undefined) return running;
    const next = Promise.resolve()
      .then(() => this.#drain(name))
      .finally(() => {
        this.#draining.delete(name);
        const held = this.#holdOf(name);
        if (held.records.length > 0 && held.retry === undefined && !this.#stopped) return this.#flush(name);
      });
    this.#draining.set(name, next);
    this.#chains.set(name, next);
    return next;
  }

  async #drain(name: string): Promise<void> {
    const held = this.#holdOf(name);
    while (held.records.length > 0 && !this.#stopped) {
      const first = held.records[0] as AcpRecord;
      const lossGap = this.#lossGaps.has(first);
      // The gap says how much was missing when it is written, not when it was queued.
      const record: AcpRecord =
        first.kind === 'gap' && lossGap && held.gap !== undefined ? { ...first, ...held.gap } : first;
      // Loss arriving while this snapshot is being written belongs to the next gap, never to bytes already handed to the disk.
      if (lossGap) held.gap = { missing: 0, bytes: 0 };
      let failure: string | undefined;
      if (isSaid(first) && !this.#prepared.has(first)) {
        // The WHOLE message is masked first, and only then cut: a value that straddles the cut is masked, not left in two halves.
        const parts = await this.#prepare(first);
        if (parts !== undefined) {
          held.bytes += parts.reduce((sum, part) => sum + sizeOf(part), 0) - sizeOf(first);
          held.records.splice(0, 1, ...parts);
          continue;
        }
        failure = 'masks unavailable';
      } else failure = await this.#write(name, record);
      if (failure !== undefined) {
        if (record.kind === 'gap' && lossGap && held.gap !== undefined) {
          held.gap.missing += record.missing;
          held.gap.bytes += record.bytes;
          if (record.seq !== undefined) held.gap.seq = Math.max(held.gap.seq ?? 0, record.seq);
        }
        held.reason = failure;
        held.tries += 1;
        // The gap is never given up: it is what says what was lost, so it keeps its counts and the failure stays until it is written.
        if (record.kind !== 'gap' && held.tries >= (this.retry.maxTries ?? MAX_TRIES)) {
          // This record will not go in: it is given up, said as a gap, and the next one gets its own tries.
          // Abandon the whole remaining block, and make its gap durable BEFORE a later seq can commit.
          const dropped = [held.records.shift() as AcpRecord];
          if (isSaid(record) && record.piece !== undefined) {
            let expected = record.piece.index + 1;
            while (held.records[0] !== undefined) {
              const next = held.records[0] as AcpRecord;
              if (
                !isSaid(next) ||
                next.piece?.index !== expected ||
                next.piece.of !== record.piece.of ||
                next.seq !== record.seq
              )
                break;
              dropped.push(held.records.shift() as AcpRecord);
              expected += 1;
            }
          }
          const bytes = dropped.reduce((sum, entry) => sum + sizeOf(entry), 0);
          held.bytes -= bytes;
          this.#giveUp(held, dropped.length, bytes, record.at, record.seq);
          const gapAt = held.records.findIndex(entry => this.#lossGaps.has(entry));
          const [gap] = held.records.splice(gapAt, 1);
          if (gap !== undefined) held.records.unshift(gap);
          held.tries = 0;
          continue;
        }
        const delays = this.retry.delaysMs ?? RETRY_DELAYS_MS;
        const pause = delays[Math.min(held.tries - 1, delays.length - 1)] ?? 1_000;
        const run = (): void => {
          held.retry = undefined;
          void this.#flush(name);
        };
        if (this.retry.after !== undefined) held.retry = this.retry.after(pause, run);
        else held.retry = this.clock.after(milliseconds(pause), run);
        return;
      }
      if (lossGap && (held.gap?.missing ?? 0) > 0) continue;
      held.records.shift();
      if (lossGap) held.gap = undefined;
      else held.bytes -= sizeOf(record);
      held.tries = 0;
      held.reason = undefined;
    }
    if (held.records.length === 0) held.reason = undefined;
    held.drained?.resolve();
    held.drained = undefined;
  }

  /** The record masked whole, a tool's text finished; `undefined` when the masker cannot be used (nothing is then written: fail closed). */
  async #mask(record: AcpRecord): Promise<AcpRecord | undefined> {
    try {
      return await this.redaction.read(async scope => {
        const whole = await finishedRecord(record, payloadMask(scope));
        const masked = (await maskDeepAsync(whole, scopeText(scope))) as AcpRecord;
        // These ids were derived from the original in the runner, before either scrubber: never redact the opaque key again.
        return 'id' in record ? ({ ...masked, id: record.id } as AcpRecord) : masked;
      });
    } catch {
      return undefined;
    }
  }

  /** A message masked whole and cut into the records a file holds; `undefined` when the masker cannot be used. */
  async #prepare(record: Said): Promise<readonly AcpRecord[] | undefined> {
    const masked = await this.#mask(record);
    if (masked === undefined) return undefined;
    const whole = masked as Said;
    const parts = split(whole);
    for (const [index, part] of parts.entries()) this.#prepared.set(part, { whole, index });
    return parts;
  }

  /** New values may have been registered while the disk refused a write. Match WHOLE again, with same-width masking so
   * the original piece boundaries and ids remain stable even when a new match crosses one of them. */
  async #remask(record: AcpRecord, prepared: { whole: Said; index: number }): Promise<AcpRecord | undefined> {
    try {
      return await this.redaction.read(async scope => {
        const text = prepared.whole.text;
        const lines =
          scope.linesAsync !== undefined
            ? await scope.linesAsync([text])
            : scope.lines !== undefined
              ? scope.lines([text])
              : undefined;
        // A provider without position-aware masking can still fail closed, with a whole-message omission on a length change.
        const checked = lines?.[0] ?? (await scopeText(scope)(text));
        const safe = checked.length === text.length ? checked : '*'.repeat(text.length);
        const whole = (await maskDeepAsync({ ...prepared.whole, text: '' }, scopeText(scope))) as Said;
        const part = split({ ...whole, text: safe })[prepared.index];
        return part === undefined ? undefined : { ...part, ...('piece' in record ? { piece: record.piece } : {}) };
      });
    } catch {
      return undefined;
    }
  }

  /** One record masked (unless it already is) and written, and the kept high seq raised after it; `undefined` when it is in the file, else why not. */
  async #write(name: string, record: AcpRecord): Promise<string | undefined> {
    const prepared = this.#prepared.get(record);
    const masked = prepared === undefined ? await this.#mask(record) : await this.#remask(record, prepared);
    if (masked === undefined) return 'masks unavailable';
    try {
      await this.state.append(ACP_TRANSCRIPTS, masked, name);
    } catch (error) {
      return reasonOf(error);
    }
    // Kept with the record, after it: a crash between the two leaves the record in the file's tail, where the read also looks.
    // Of a message cut in several, only once the LAST is in: a block with a piece missing is not committed, a resume sends it again.
    if ((masked.seq ?? 0) > 0 && endsMessage(masked)) await this.keepHighSeq(name, masked.seq ?? 0);
    return undefined;
  }

  /** Resolves once every append asked for this file so far has been written (or has failed): never rejects. */
  async settled(name: string): Promise<void> {
    await (this.#chains.get(name) ?? Promise.resolve()).catch(() => undefined);
    // A file that cannot be written holds its records: it is settled when they are in, or the caller's own bound runs out.
    await this.#held.get(name)?.drained?.promise;
  }

  /** The same, by the file's path: whichever file of this plugin it is. */
  async settledFile(file: string): Promise<void> {
    for (const name of [...this.#chains.keys()]) if (this.fileOf(name) === file) await this.settled(name);
  }

  /** The newest `limit` records of a file, oldest first. */
  async records(name: string, limit: number): Promise<readonly AcpRecord[]> {
    await (this.#chains.get(name) ?? Promise.resolve());
    const read = await this.state.tail(ACP_TRANSCRIPTS, { maxBytes: TAIL_BYTES, name }).catch(() => undefined);
    return read === undefined ? [] : read.records.slice(-limit);
  }

  /** {@link records} for whoever shows them. The file is not touched. */
  async shown(name: string, limit: number): Promise<readonly AcpRecord[]> {
    const records = await this.records(name, limit);
    if (!records.some(goesOn)) return records;
    return await this.redaction.read(async scope => {
      const mask = payloadMask(scope);
      const shown: AcpRecord[] = [];
      for (const record of records) shown.push(await shownRecord(record, mask));
      return shown;
    });
  }

  /**
   * The highest `seq` any record of a file carries: how far the agent's own numbering has been committed (0 when it numbered nothing,
   * as dsh does). It is read from the end of the file, where a numbered session's newest records are. A resume names it as
   * `lastSeq`, and an update at or below it is a duplicate.
   */
  async highSeq(name: string): Promise<number> {
    await (this.#chains.get(name) ?? Promise.resolve());
    const marker = await this.state.read(ACP_HIGH_SEQ, name).catch(() => undefined);
    const kept = marker !== undefined && marker.ok ? (marker.value?.seq ?? 0) : 0;
    // A last piece alone is no proof: a crash may have abandoned its earlier piece. Only a contiguous whole block or a
    // durable gap is recovery evidence. The marker covers whole blocks older than the bounded tail.
    let high = kept;
    const blocks = new Map<number, { next: number; of: number }>();
    for (const record of await this.records(name, Number.MAX_SAFE_INTEGER)) {
      const seq = record.seq ?? 0;
      if (seq <= kept) continue;
      if (isSaid(record) && record.piece !== undefined) {
        const { index, of } = record.piece;
        const block = blocks.get(seq);
        if (index === 0) blocks.set(seq, { next: 1, of });
        else if (block?.next === index && block.of === of) block.next += 1;
        else blocks.set(seq, { next: -1, of });
        if (blocks.get(seq)?.next !== of) continue;
        blocks.delete(seq);
      }
      if (record.kind === 'gap') for (const pending of blocks.keys()) if (pending <= seq) blocks.delete(pending);
      if (blocks.size === 0) high = Math.max(high, seq);
    }
    return high;
  }

  /** Raises the transcript's kept high seq to `seq`, never lowers it. A write that fails is dropped, never thrown at the pump. */
  private async keepHighSeq(name: string, seq: number): Promise<void> {
    try {
      await this.state.update(
        ACP_HIGH_SEQ,
        current => (current !== undefined && current.seq >= seq ? current : { seq }),
        name,
      );
    } catch {
      // Dropped: the transcript's tail is still read at a resume.
    }
  }

  /** The ferret's most recently written transcript: the one its latest session wrote. */
  async latest(ferret: FerretId): Promise<string | undefined> {
    const names = (await this.state.list(ACP_TRANSCRIPTS).catch(() => [] as readonly string[])).filter(name =>
      name.startsWith(`${ferret}.`),
    );
    let best: { readonly name: string; readonly at: number } | undefined;
    for (const name of names) {
      const at = (await this.state.stat(ACP_TRANSCRIPTS, name).catch(() => undefined))?.modifiedMs ?? 0;
      if (best === undefined || at > best.at) best = { name, at };
    }
    return best?.name;
  }
}

/**
 * The one turn each ferret's agent is running (`pending/<ferret>.json`), so a daemon restart can tell a turn it cut off from one
 * that ended, however long the turn's transcript grew. Every failure is swallowed: a pending marker that cannot be kept must
 * never fail the agent's prompt, and one that cannot be read says nothing was cut off.
 */
export class PendingTurns {
  constructor(private readonly state: StatePort) {}

  async mark(ferret: FerretId, transcript: string, at: string): Promise<void> {
    await this.state.write(ACP_PENDING, { transcript, at }, ferret).catch(() => undefined);
  }

  async clear(ferret: FerretId): Promise<void> {
    await this.state.remove(ACP_PENDING, ferret).catch(() => undefined);
  }

  /** The pending turn, removed as it is read: a cut-off turn is said once. */
  async take(ferret: FerretId): Promise<{ readonly transcript: string; readonly at: string } | undefined> {
    const read = await this.state.read(ACP_PENDING, ferret).catch(() => undefined);
    if (read === undefined || !read.ok || read.value === undefined) return undefined;
    await this.clear(ferret);
    return read.value;
  }
}
