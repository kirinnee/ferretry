import type { Log, StatePort } from '@ferretry/kernel/contract';
import { canonicalJsonValue } from '@ferretry/std';
import { FerretConfigFile, FerretHistoryFiles, FerretStateFile } from '../../../contract/index.ts';
import type { SessionIndex } from '../../lib/ports.ts';
import type { SessionId } from '../../lib/session-id.ts';
import type { IndexedSession } from '../../lib/storage-types.ts';
import { JournalScanner, journalFingerprint, parseSessionEvent } from '../../lib/storage/journal.ts';
import { planIndexRebuild, type DocumentSource } from '../../lib/storage/rebuild.ts';
import { JOURNAL_PAGE_BYTES, journalLinesAt, journalPages } from './journal-read.ts';
import { fileOf } from './session-storage-support.ts';

/** What a paged journal sync works through: the state port, the index it writes, and how it yields. */
export interface JournalSyncDeps {
  readonly state: StatePort;
  readonly index: SessionIndex;
  readonly log: Log;
  readonly yieldToLoop: () => Promise<void>;
}

/**
 * The session's journal brought level with its index row a page at a time, and the row after it. `undefined`: this
 * session has no journal worth a paged read (none, or no valid line), and the caller reads it whole.
 *
 * A journal still the file its row was last made level with (the row's recorded version) is not read at all. Else the
 * row's last event pointer is proved by one read of exactly its bytes, and only what lies past it is read: a page
 * of at most {@link JOURNAL_PAGE_BYTES}, its pointers written to the index as that page's own transaction (a row and
 * its pointers always agree, so a crash between pages leaves a shorter journal's worth, never a wrong one), then
 * the loop is handed back. A row whose last pointer does not prove is read again from the journal's first byte.
 */
export async function syncJournalPaged(
  deps: JournalSyncDeps,
  id: SessionId,
): Promise<{ readonly session: IndexedSession | undefined } | undefined> {
  const version = await deps.state.version(FerretHistoryFiles, id).catch(() => undefined);
  if (version === undefined || version.size === 0) return undefined;
  const current = deps.index.findSession(id);
  const etag = version.settled === true ? version.etag : undefined;
  if (current?.journal != null && etag !== undefined && current.journalVersion === etag) return { session: current };
  let from = 0;
  let lines = 0;
  let line = 1;
  let sequence = 0;
  let resumed = false;
  const last =
    current?.journal != null && current.lastSequence > 0
      ? deps.index.eventPointers(id, current.lastSequence - 1, 1)[0]
      : undefined;
  if (current?.journal != null && last !== undefined && last.sequence === current.lastSequence) {
    const held = (await journalLinesAt(deps.state, id, [last])).get(last.byteOffset);
    const event = held === undefined ? undefined : parseSessionEvent(held, id);
    if (event?.sequence === last.sequence && event.time === last.time && event.type === last.type) {
      const past = last.byteOffset + last.byteLength + 1;
      from = await resumeAt(deps.state, id, current.journalEnd, past, version.size);
      lines = current.journal.size;
      line = current.journalLine;
      sequence = current.lastSequence;
      resumed = true;
    }
  }
  const [config, state] = await Promise.all([
    readDocumentSource(deps.state, FerretConfigFile, id),
    readDocumentSource(deps.state, FerretStateFile, id),
  ]);
  const file = fileOf(FerretHistoryFiles, id);
  let committed = resumed;
  let stable = true;
  try {
    for await (const page of journalPages(deps.state, id, from)) {
      stable &&= page.version.etag === version.etag;
      const scanner = new JournalScanner({ file, sessionId: id, from, firstLine: line, previousSequence: sequence });
      for (const entry of page.lines) scanner.push({ value: entry.value, offset: entry.offset, length: entry.length });
      const scan = scanner.scan();
      lines += scanner.count;
      line = scan.lineAtOffset;
      sequence = scan.lastSequence;
      from = page.next;
      const fingerprint = journalFingerprint(lines);
      if (fingerprint === null) continue;
      const planned = planIndexRebuild([
        {
          id,
          config,
          state,
          journal: {
            file,
            scan,
            fingerprint,
            ...(page.end && stable && etag !== undefined ? { version: etag } : {}),
          },
        },
      ]);
      const session = planned.sessions[0] as IndexedSession;
      if (committed) deps.index.appendEvents(session, planned.events);
      else deps.index.replaceSession(session, planned.events);
      committed = true;
      if (!page.end) await deps.yieldToLoop();
    }
  } catch (error) {
    // A read that fails part way leaves what it indexed (every page is whole), as a damaged journal always did.
    deps.log.warn('a journal could not be read to its end', {
      session: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return committed ? { session: deps.index.findSession(id) } : undefined;
}

/**
 * Where a resumed read begins: the row's recorded journal end (the lines between the last event and it were already
 * read and counted, so reading them again would count them twice), if it is a line boundary of the journal as it now
 * stands (it lies inside the file and the byte before it is a newline); else just past the last event pointer.
 */
async function resumeAt(
  state: StatePort,
  id: SessionId,
  end: number | undefined,
  past: number,
  size: number,
): Promise<number> {
  if (end === undefined || end < past || end > size) return past;
  if (end === past) return end;
  const range = await state.range(FerretHistoryFiles, { offset: end - 1, length: 1, name: id }).catch(() => undefined);
  return range !== undefined && range.next === end ? end : past;
}

/** A document of a session as the rebuild takes it: its value canonical, or why it could not be read. */
export async function readDocumentSource(
  state: StatePort,
  file: typeof FerretConfigFile | typeof FerretStateFile,
  id: SessionId,
): Promise<DocumentSource | undefined> {
  const read =
    file === FerretConfigFile ? await state.read(FerretConfigFile, id) : await state.read(FerretStateFile, id);
  if (!read.ok) return { file: fileOf(file, id), problem: read.error.sentence };
  if (read.value === undefined) return undefined;
  return { file: fileOf(file, id), value: canonicalJsonValue(read.value) };
}
