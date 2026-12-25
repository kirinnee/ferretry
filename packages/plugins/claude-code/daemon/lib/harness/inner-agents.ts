/**
 * THE AGENTS A CLAUDE STARTED INSIDE ITSELF, as far as their files show. Claude writes each one to
 * `<conversation id>/subagents/agent-<id>.jsonl` beside the conversation. The folder alone proves nothing (half of them hold only
 * compaction records), and neither does an empty file or one that was copied: only a record of type `assistant` with usage
 * counts, and its time is the one written INSIDE the record, never the file's date.
 */
/** The most agent files looked at for one ferret, and the bytes read from the end of each. */
/** The most files READ (their end taken) in one look; a file seen at the same size costs none. More than this left = `unreadable` for now. */
const INNER_READS = 200;
/** The most files one look walks at all; more files than this = `unreadable` (the rest is not looked at, and that is said). */
const INNER_NAMES = 2_000;
const INNER_TAIL_BYTES = 256 * 1024;

/** The newest time (epoch ms) of a record that carries usage, in the end of an agent file; `undefined` when none does. */
function lastUsageAt(text: string): number | undefined {
  let newest: number | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes('"usage"')) continue;
    try {
      const record = JSON.parse(line) as { type?: unknown; timestamp?: unknown; message?: { usage?: unknown } };
      if (record.type !== 'assistant' || typeof record.message?.usage !== 'object' || record.message.usage === null)
        continue;
      const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
      if (Number.isFinite(at)) newest = newest === undefined ? at : Math.max(newest, at);
    } catch {
      // a cut first line of the tail, or a half-written last one: not a record
    }
  }
  return newest;
}

/** The room one look has: past it the answer is `unreadable` (what was seen so far is kept for the next look), never "no agents". */
const INNER_LOOK_MS = 1_500;

/** What is remembered of one agent file between looks: its size when read, and the newest usage time in it. */
export interface InnerFileMemo {
  readonly size: number;
  readonly at: number | undefined;
}

export interface InnerReadPorts {
  /** The agent file names of the folder; `undefined` when the folder is not there (no agent was ever started). A failure throws. */
  list(): Promise<readonly string[] | undefined>;
  size(name: string): Promise<number | undefined>;
  tail(name: string, bytes: number): Promise<string>;
  nowMs(): number;
}

/**
 * ONE look at a ferret's agent files, bounded: files seen at the same size are not read again; the look stops at the FIRST file with usage
 * at or after `sinceMs`; it never takes longer than {@link INNER_LOOK_MS} (then `unreadable`, with what was learnt kept in `memo`); and a
 * failure to list or read is `unreadable` too, never "none".
 */
export async function readInnerAgents(
  io: InnerReadPorts,
  memo: Map<string, InnerFileMemo>,
  sinceMs?: number,
): Promise<{ readonly files: number; readonly lastUsageAtMs?: number; readonly unreadable?: true } | undefined> {
  const started = io.nowMs();
  let files = 0;
  let last: number | undefined;
  try {
    const listed = await io.list();
    if (listed === undefined) return undefined;
    const all = listed.filter(name => /^agent-[^/]*\.jsonl$/u.test(name));
    const names = all.slice(0, INNER_NAMES);
    // Files not walked or not read yet are NOT "no agent": the answer says so and the next look goes on from what was learnt.
    let incomplete = all.length > names.length;
    let reads = 0;
    for (const gone of [...memo.keys()]) if (!names.includes(gone)) memo.delete(gone);
    for (const name of names) {
      if (io.nowMs() - started > INNER_LOOK_MS)
        return { files, ...(last === undefined ? {} : { lastUsageAtMs: last }), unreadable: true };
      const size = await io.size(name);
      if (size === undefined || size === 0) continue;
      const known = memo.get(name);
      let at = known?.size === size ? known.at : undefined;
      if (known?.size !== size) {
        if (reads >= INNER_READS) {
          incomplete = true;
          continue;
        }
        reads += 1;
        at = lastUsageAt(await io.tail(name, INNER_TAIL_BYTES));
        memo.set(name, { size, at });
      }
      // The end of a large file shows no usage: a last record bigger than the piece taken may hide it, so this is not "no agent".
      if (at === undefined && size > INNER_TAIL_BYTES) incomplete = true;
      if (at === undefined) continue;
      files += 1;
      last = last === undefined ? at : Math.max(last, at);
      if (sinceMs !== undefined && at >= sinceMs) break;
    }
    const seen = { files, ...(last === undefined ? {} : { lastUsageAtMs: last }) };
    if (incomplete) return { ...seen, unreadable: true };
    return files === 0 ? undefined : seen;
  } catch {
    return { files, ...(last === undefined ? {} : { lastUsageAtMs: last }), unreadable: true };
  }
}
