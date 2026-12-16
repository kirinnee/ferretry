import { join } from 'node:path';
import {
  NotificationRecordSchema,
  type FileSystemPort,
  type FoundationPaths,
  type NotificationDeliveryLedger,
  type NotificationLedgerEntry,
  type NotificationLedgerHealth,
  type NotificationOutcomeRecord,
  type NotificationRecord,
} from '../../lib/index.ts';

/** What this ledger says about the lines it had to skip. */
export interface NotificationLedgerDiagnostics {
  warn(message: string): void;
}

/**
 * Durable notification decision state, as append-only JSONL.
 *
 * Every complete line should be one valid phase, every identity has at most one requested and one
 * outcome line, and an outcome only follows its request. A line that breaks this — malformed, of a shape
 * this daemon cannot read, or out of phase — is SKIPPED and counted, and every other line is still read.
 * The ledger used to fail closed on such a line, and one record an upgrade could not read (the agenda
 * rename's `attentionId`) silenced every push on every daemon that held one. Skipping costs at worst one
 * repeat push for the identity the skipped line named; refusing cost every push. The count is said in the
 * daemon log whenever it changes, and `fy doctor` reports it ({@link inspect}). An unterminated final
 * fragment is a crash artefact and is ignored without being counted.
 *
 * This file is decision state, not only evidence. Truncating or rotating it forgets delivered
 * identities and can cause one duplicate per retry then in flight. It has no admission cap, and bounded
 * rotation remains a follow-up.
 *
 * READS FOLD ONLY WHAT WAS APPENDED. Every push decision looks its identity up, and a busy machine's file
 * reached 25,000 lines (8 MB): parsing and schema-checking all of it per lookup was a recurring event-loop
 * stall on 2026-12-16. The file is still read whole every time — it stays the truth — but when the complete
 * lines read before are still its exact prefix, only the lines after them are parsed. Anything else (a
 * truncation, a rewrite, a rotation) is read from the start.
 */
export class FileNotificationDeliveryLedger implements NotificationDeliveryLedger {
  readonly path: string;
  /** The skipped-line count last said in the log, so a lookup says it only when it changes. */
  #toldSkipped = 0;
  /** The last reading, and the complete lines it was folded from. */
  #folded: LedgerFold | undefined;

  constructor(
    paths: FoundationPaths,
    private readonly files: Pick<FileSystemPort, 'readText' | 'appendLineDurable'>,
    private readonly diagnostics?: NotificationLedgerDiagnostics,
  ) {
    this.path = join(paths.state, 'notifications.jsonl');
  }

  async append(record: NotificationRecord): Promise<void> {
    await this.files.appendLineDurable(this.path, JSON.stringify(NotificationRecordSchema.parse(record)));
  }

  async find(key: string): Promise<NotificationLedgerEntry | undefined> {
    return (await this.read()).entries.get(key);
  }

  async entries(): Promise<readonly NotificationLedgerEntry[]> {
    return [...(await this.read()).entries.values()];
  }

  /** How the ledger reads now: the lines it skips and the newest outcome. Total. */
  async inspect(): Promise<NotificationLedgerHealth> {
    try {
      const { skipped, latestOutcome } = await this.read();
      return { readable: true, skipped, ...(latestOutcome === undefined ? {} : { latestOutcome }) };
    } catch (error) {
      return { readable: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  private async read(): Promise<LedgerReading> {
    const reading = readLedger((await this.files.readText(this.path)) ?? '', this.#folded);
    this.#folded = reading;
    if (reading.skipped !== this.#toldSkipped) {
      this.#toldSkipped = reading.skipped;
      this.warn(
        reading.skipped === 0
          ? `${this.path} reads cleanly again`
          : `${this.path}: ${reading.skipped} unreadable line${reading.skipped === 1 ? '' : 's'} skipped (first: line ${reading.firstSkippedLine}, ${reading.firstSkippedReason}); every other line is read`,
      );
    }
    return reading;
  }

  private warn(message: string): void {
    try {
      this.diagnostics?.warn(message);
    } catch {
      // Saying a line was skipped must never be what fails a lookup.
    }
  }
}

interface LedgerReading {
  readonly entries: ReadonlyMap<string, NotificationLedgerEntry>;
  readonly skipped: number;
  readonly firstSkippedLine?: number;
  readonly firstSkippedReason?: string;
  readonly latestOutcome?: NotificationOutcomeRecord;
}

/** A reading together with what it was folded from, so the next read can go on from it. */
interface LedgerFold extends LedgerReading {
  /** The complete lines read, newline included. */
  readonly complete: string;
  /** How many lines that was. */
  readonly lines: number;
}

/**
 * The ledger as `text` has it. When `previous` was folded from an exact prefix of its complete lines, only
 * the lines after that prefix are parsed, onto a copy of what `previous` found — the same reading a fold
 * from the start would give, because the fold is line by line in order.
 */
function readLedger(text: string, previous?: LedgerFold): LedgerFold {
  const complete = completeLines(text);
  const continues = previous !== undefined && complete.startsWith(previous.complete);
  if (continues && complete.length === previous.complete.length) return previous;
  const entries = new Map<string, NotificationLedgerEntry>(continues ? previous.entries : []);
  let skipped = continues ? previous.skipped : 0;
  let firstSkippedLine = continues ? previous.firstSkippedLine : undefined;
  let firstSkippedReason = continues ? previous.firstSkippedReason : undefined;
  let latestOutcome = continues ? previous.latestOutcome : undefined;
  const before = continues ? previous.lines : 0;
  const skip = (line: number, reason: string) => {
    skipped += 1;
    if (firstSkippedLine === undefined) {
      firstSkippedLine = line;
      firstSkippedReason = reason;
    }
  };
  const appended = complete.slice(continues ? previous.complete.length : 0);
  const lines = appended === '' ? [] : appended.slice(0, -1).split('\n');
  for (const [offset, line] of lines.entries()) {
    const index = before + offset;
    const parsed = parseLine(line);
    if (!parsed.ok) {
      skip(index + 1, parsed.reason);
      continue;
    }
    const record = parsed.record;
    const entry = entries.get(record.key);
    if (record.phase === 'requested') {
      if (entry !== undefined) skip(index + 1, 'a second request for one notification');
      else entries.set(record.key, { requested: record });
    } else if (entry === undefined) {
      skip(index + 1, 'an outcome before its request');
    } else if (entry.outcome !== undefined) {
      skip(index + 1, 'a second outcome for one notification');
    } else {
      entries.set(record.key, { ...entry, outcome: record });
      latestOutcome = record;
    }
  }
  return {
    complete,
    lines: before + lines.length,
    entries,
    skipped,
    ...(firstSkippedLine === undefined ? {} : { firstSkippedLine, firstSkippedReason }),
    ...(latestOutcome === undefined ? {} : { latestOutcome }),
  };
}

function completeLines(text: string): string {
  if (text.endsWith('\n')) return text;
  const lastNewline = text.lastIndexOf('\n');
  return lastNewline === -1 ? '' : text.slice(0, lastNewline + 1);
}

function parseLine(
  line: string,
): { readonly ok: true; readonly record: NotificationRecord } | { readonly ok: false; readonly reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { ok: false, reason: 'malformed JSON' };
  }
  const parsed = NotificationRecordSchema.safeParse(value);
  return parsed.success
    ? { ok: true, record: parsed.data }
    : { ok: false, reason: 'not a phase record this daemon reads' };
}
