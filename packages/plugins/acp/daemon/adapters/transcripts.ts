import { createHash } from 'node:crypto';
import type { FerretId, Redaction, StatePort } from '@ferretry/kernel/contract';
import { ACP_HIGH_SEQ, ACP_PENDING, type AcpRecord, ACP_TRANSCRIPTS } from '../../contract/index.ts';
import { maskDeepAsync, scopeText } from '../lib/scrub.ts';

/** How much of the end of a transcript one read takes: a turn's records are near the end. */
const TAIL_BYTES = 1024 * 1024;

/**
 * The ferrets' `acp-v1` transcripts, one file per ferret and ACP session, in this plugin's own state (`0600`, in its own
 * folder). Appends to one file are made one at a time in the order they were asked, so a record never lands before the one it
 * follows. The agent's own session id is never a file name: it is digested.
 */
export class TranscriptFiles {
  readonly #chains = new Map<string, Promise<void>>();

  constructor(
    private readonly state: StatePort,
    private readonly redaction: Redaction,
  ) {}

  /** Where a file is on disk: only to name it to the Tail, which reads it. */
  fileOf(name: string): string {
    return this.state.pathOf(ACP_TRANSCRIPTS, name);
  }

  nameOf(ferret: FerretId, sessionId: string): string {
    return `${ferret}.${createHash('sha256').update(sessionId).digest('hex').slice(0, 16)}`;
  }

  /**
   * Appends `records` in order after everything already asked for this file, each passed through the kernel's Vault masker
   * (every registered secret value, not just the MCP ones the runner handed the agent) BEFORE it is written: no record
   * reaches the disk unmasked. A masker that fails drops the records (fail closed); a write that fails is dropped too, never
   * thrown at the agent's pump.
   */
  append(name: string, records: readonly AcpRecord[]): Promise<void> {
    if (records.length === 0) return this.#chains.get(name) ?? Promise.resolve();
    const next = (this.#chains.get(name) ?? Promise.resolve()).then(async () => {
      const masked = await this.redaction
        .read(async scope => {
          const text = scopeText(scope);
          const masked: AcpRecord[] = [];
          for (const record of records) masked.push((await maskDeepAsync(record, text)) as AcpRecord);
          return masked;
        })
        .catch(() => undefined);
      let high = 0;
      let written = true;
      for (const record of masked ?? []) {
        // A record that did not reach the file must not advance the marker: the agent would then be told it was seen.
        const ok = await this.state.append(ACP_TRANSCRIPTS, record, name).then(
          () => true,
          () => false,
        );
        if (ok) high = Math.max(high, record.seq ?? 0);
        else written = false;
      }
      // Kept with the record, after it: a crash between the two leaves the record in the file's tail, where the read also looks.
      if (high > 0 && written) await this.keepHighSeq(name, high);
    });
    this.#chains.set(name, next);
    return next;
  }

  /** Resolves once every append asked for this file so far has been written (or has failed): never rejects. */
  async settled(name: string): Promise<void> {
    await (this.#chains.get(name) ?? Promise.resolve()).catch(() => undefined);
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

  /**
   * The highest `seq` any record of a file carries: how far the agent's own numbering has been committed (0 when it numbered nothing,
   * as dsh does). It is read from the end of the file, where a numbered session's newest records are. A resume names it as
   * `lastSeq`, and an update at or below it is a duplicate.
   */
  async highSeq(name: string): Promise<number> {
    await (this.#chains.get(name) ?? Promise.resolve());
    const marker = await this.state.read(ACP_HIGH_SEQ, name).catch(() => undefined);
    const kept = marker !== undefined && marker.ok ? (marker.value?.seq ?? 0) : 0;
    // The marker is the durable answer; the tail still counts for a transcript written before the marker existed.
    return (await this.records(name, Number.MAX_SAFE_INTEGER)).reduce(
      (high, record) => Math.max(high, record.seq ?? 0),
      kept,
    );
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
