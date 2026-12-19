/**
 * The journal file: read it back (dropping and counting a torn last line) and append to it (one whole line per write; an fsync
 * at each tool boundary, never per token). Plain functions and one small writer over a file descriptor: the only place the
 * agent touches the disk for its history.
 */
import { closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { type EventBody, type JournalEvent, JournalEventSchema } from './events.ts';

export interface JournalRead {
  readonly events: readonly JournalEvent[];
  /** Lines that were not a whole, valid event. A torn LAST line is the usual one (a kill mid-write). */
  readonly dropped: number;
  /** Where the good part of the file ends, in bytes: a torn tail is cut here before anything is appended. */
  readonly goodBytes: number;
}

/** Reads a journal. A missing file is an empty journal. A final line with no newline is torn, whatever it parses as. */
export function readJournal(path: string): JournalRead {
  if (!existsSync(path)) return { events: [], dropped: 0, goodBytes: 0 };
  const raw = readFileSync(path);
  const events: JournalEvent[] = [];
  let dropped = 0;
  let goodBytes = 0;
  let start = 0;
  let lastSeq = 0;
  while (start < raw.length) {
    const feed = raw.indexOf(0x0a, start);
    if (feed < 0) {
      dropped += 1;
      break;
    }
    const line = raw.subarray(start, feed).toString('utf8');
    start = feed + 1;
    if (line.trim() === '') {
      goodBytes = start;
      continue;
    }
    const parsed = parseLine(line);
    // A line out of order is as damaged as one that does not parse: sequence numbers are the exactly-once key.
    if (parsed === undefined || parsed.seq <= lastSeq) {
      dropped += 1;
      goodBytes = start;
      continue;
    }
    lastSeq = parsed.seq;
    events.push(parsed);
    goodBytes = start;
  }
  return { events, dropped, goodBytes };
}

function parseLine(line: string): JournalEvent | undefined {
  try {
    const parsed = JournalEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Appends numbered events. Owned by one session; not shared. */
export class JournalWriter {
  #fd: number | undefined;
  #seq: number;

  private constructor(
    fd: number,
    seq: number,
    private readonly now: () => Date,
  ) {
    this.#fd = fd;
    this.#seq = seq;
  }

  /** Opens (creating, 0600, in a 0700 folder) and cuts off a torn tail so the next line never glues onto it. */
  /**
   * `floor` is the highest seq the runner is known to have recorded (`_meta.lastSeq` of a resume): numbering starts above the larger of it
   * and the journal's own last line, so a tail lost before it reached the disk can never make a new event reuse a seq the runner has.
   */
  static open(path: string, read: JournalRead, now: () => Date, floor = 0): JournalWriter {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const fd = openSync(path, 'a+', 0o600);
    try {
      ftruncateSync(fd, read.goodBytes);
    } catch {
      closeSync(fd);
      throw new Error('the journal could not be opened for writing');
    }
    const last = Math.max(read.events.at(-1)?.seq ?? 0, Number.isSafeInteger(floor) ? floor : 0);
    return new JournalWriter(fd, last, now);
  }

  get lastSeq(): number {
    return this.#seq;
  }

  /** Numbers, dates and writes one event as one line. `sync` also forces it to disk (the tool boundaries). */
  append(body: EventBody, sync: boolean): JournalEvent {
    const fd = this.#fd;
    if (fd === undefined) throw new Error('the journal is closed');
    const event = { ...body, seq: this.#seq + 1, at: this.now().toISOString() } as JournalEvent;
    const line = Buffer.from(`${JSON.stringify(event)}\n`, 'utf8');
    let written = 0;
    while (written < line.length) written += writeSync(fd, line, written);
    if (sync) fsyncSync(fd);
    this.#seq = event.seq;
    return event;
  }

  close(): void {
    const fd = this.#fd;
    this.#fd = undefined;
    if (fd !== undefined) closeSync(fd);
  }
}
