import { createHash } from 'node:crypto';
import type { FerretId, StatePort } from '@ferretry/kernel/contract';
import { type AcpRecord, ACP_TRANSCRIPTS } from '../../contract/index.ts';

/** How much of the end of a transcript one read takes: a turn's records are near the end. */
const TAIL_BYTES = 1024 * 1024;

/**
 * The ferrets' `acp-v1` transcripts, one file per ferret and ACP session, in this plugin's own state (`0600`, in its own
 * folder). Appends to one file are made one at a time in the order they were asked, so a record never lands before the one it
 * follows. The agent's own session id is never a file name: it is digested.
 */
export class TranscriptFiles {
  readonly #chains = new Map<string, Promise<void>>();

  constructor(private readonly state: StatePort) {}

  nameOf(ferret: FerretId, sessionId: string): string {
    return `${ferret}.${createHash('sha256').update(sessionId).digest('hex').slice(0, 16)}`;
  }

  /** Appends `records` in order after everything already asked for this file. A write that fails is dropped, never thrown at the agent's pump. */
  append(name: string, records: readonly AcpRecord[]): Promise<void> {
    if (records.length === 0) return this.#chains.get(name) ?? Promise.resolve();
    const next = (this.#chains.get(name) ?? Promise.resolve()).then(async () => {
      for (const record of records) await this.state.append(ACP_TRANSCRIPTS, record, name).catch(() => undefined);
    });
    this.#chains.set(name, next);
    return next;
  }

  /** The newest `limit` records of a file, oldest first. */
  async records(name: string, limit: number): Promise<readonly AcpRecord[]> {
    await (this.#chains.get(name) ?? Promise.resolve());
    const read = await this.state.tail(ACP_TRANSCRIPTS, { maxBytes: TAIL_BYTES, name }).catch(() => undefined);
    return read === undefined ? [] : read.records.slice(-limit);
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
