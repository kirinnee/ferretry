import { appendFile, mkdir, open, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * FAKE DATA ONLY: a synthetic harness history on a real disk, for the index stall bench. It writes a Claude `projects/<folder>/<id>.jsonl`
 * tree and a Codex `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` tree in the shape the index walks, with modification times spread over
 * the past {@link SPAN_DAYS} days so the newest few are "hot" and the rest are old, as a real store is. Nothing here reads or names a real
 * transcript, and every path is under the folder the caller hands over (the bench makes it with `mkdtemp(os.tmpdir())` and removes it).
 */

/** How far back the oldest file's modification time reaches. */
const SPAN_DAYS = 180;
const DAY_MS = 86_400_000;
/** Files written at once. */
const WRITE_CONCURRENCY = 64;
/** Claude files per project folder. */
const CLAUDE_FILES_PER_FOLDER = 100;
/** Codex files per day folder. */
const CODEX_FILES_PER_DAY = 30;
const GIB = 1024 * 1024 * 1024;

/** The shape of a store of `files` transcripts: Claude project folders of {@link CLAUDE_FILES_PER_FOLDER}, and Codex for the rest (about a ninth). */
function shapeOf(files: number): {
  readonly claudeFolders: number;
  readonly claude: number;
  readonly codex: number;
} {
  const claudeFolders = Math.max(1, Math.round(files / 110));
  const claude = Math.min(files, claudeFolders * CLAUDE_FILES_PER_FOLDER);
  return { claudeFolders, claude, codex: files - claude };
}

/** A conversation id that is a UUID and the same on every run: `n` spelt into the last group. */
export const idOf = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

const record = (value: Record<string, unknown>): string => `${JSON.stringify(value)}\n`;
const stamp = (ms: number): string => new Date(ms).toISOString();
const TOPICS = ['login', 'billing', 'deploy', 'cache', 'search', 'render', 'schema', 'upgrade', 'invoice', 'queue'];
const topicOf = (n: number): string => `${TOPICS[n % TOPICS.length]} ${TOPICS[(n * 7) % TOPICS.length]} module ${n}`;

/** One exchange (a question and its answer) in Claude's record shape. */
export function claudeExchange(n: number, cwd: string, at: number): string {
  const common = { cwd, sessionId: idOf(n), timestamp: stamp(at) };
  return (
    record({
      type: 'user',
      ...common,
      uuid: `u-${n}-${at}`,
      message: { role: 'user', content: `please look at the ${topicOf(n)} and tell me what is wrong with it` },
    }) +
    record({
      type: 'assistant',
      ...common,
      uuid: `a-${n}-${at}`,
      message: {
        role: 'assistant',
        model: 'claude-fixture-1',
        content: [
          { type: 'text', text: `I read the ${topicOf(n)}; the cause is in the retry loop, and here is the fix.` },
        ],
      },
    })
  );
}

/** A Codex rollout's header and one exchange. */
function codexExchange(n: number, cwd: string, at: number): string {
  const line = (type: string, payload: Record<string, unknown>) => record({ timestamp: stamp(at), type, payload });
  return (
    line('session_meta', { id: idOf(n), cwd }) +
    line('response_item', {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: `please look at the ${topicOf(n)} and tell me what is wrong with it` }],
    }) +
    line('response_item', {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: `I read the ${topicOf(n)}; the cause is in the retry loop.` }],
    })
  );
}

/** Where a file's modification time falls: a fixed spread over {@link SPAN_DAYS}, the same on every run. */
function ageMsOf(n: number): number {
  const fraction = ((n * 2_654_435_761) % 1000) / 1000;
  return Math.round(fraction * SPAN_DAYS * DAY_MS);
}

/** Runs `work` over `items`, `WRITE_CONCURRENCY` at a time. */
async function inPool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const mine = next++;
      if (mine >= items.length) return;
      await work(items[mine] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, items.length) }, lane));
}

export interface SyntheticStore {
  /** The Claude home (`projects/…` sits in it) and the Codex home (`sessions/…` sits in it), both under the folder given. */
  readonly claudeHome: string;
  readonly codexHome: string;
  /** Every transcript's path relative to its home, newest first (the hot ones lead). */
  readonly claudePaths: readonly string[];
  readonly codexPaths: readonly string[];
  readonly files: number;
  /** Bytes the generator wrote as file contents (a sparse file counts only what it wrote, not what it spans). */
  readonly bytesWritten: number;
}

/**
 * A store of `files` transcripts of `bytesEach` (at least the exchange's own size) under `folder`, made at `nowMs`. Claude files are
 * `projects/-work-pNNN/<id>.jsonl`; Codex ones are `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`. A folder's modification time is
 * its newest file's, as a real folder's is.
 */
export async function writeStore(
  folder: string,
  files: number,
  nowMs: number,
  options: { readonly bytesEach?: number; readonly firstId?: number } = {},
): Promise<SyntheticStore> {
  const shape = shapeOf(files);
  const claudeHome = join(folder, 'claude');
  const codexHome = join(folder, 'codex');
  const firstId = options.firstId ?? 1;
  const jobs: { path: string; home: string; relative: string; mtime: number; text: string }[] = [];
  for (let i = 0; i < shape.claude; i += 1) {
    const n = firstId + i;
    const mtime = nowMs - ageMsOf(i);
    const relative = `projects/-work-p${String(Math.floor(i / CLAUDE_FILES_PER_FOLDER)).padStart(4, '0')}/${idOf(n)}.jsonl`;
    jobs.push({
      path: join(claudeHome, relative),
      home: claudeHome,
      relative,
      mtime,
      text: padded(claudeExchange, n, '/work/p', mtime, options.bytesEach),
    });
  }
  for (let i = 0; i < shape.codex; i += 1) {
    const n = firstId + shape.claude + i;
    const mtime = nowMs - ageMsOf(i);
    const day = new Date(nowMs - Math.floor(i / CODEX_FILES_PER_DAY) * DAY_MS);
    const [year, month, date] = [
      String(day.getUTCFullYear()),
      String(day.getUTCMonth() + 1).padStart(2, '0'),
      String(day.getUTCDate()).padStart(2, '0'),
    ];
    const relative = `sessions/${year}/${month}/${date}/rollout-${year}-${month}-${date}T10-00-00-${idOf(n)}.jsonl`;
    jobs.push({
      path: join(codexHome, relative),
      home: codexHome,
      relative,
      mtime,
      text: padded(codexExchange, n, '/work/c', mtime, options.bytesEach),
    });
  }
  const folders = new Set(jobs.map(job => job.path.slice(0, job.path.lastIndexOf('/'))));
  for (const each of folders) await mkdir(each, { recursive: true });
  let bytesWritten = 0;
  await inPool(jobs, async job => {
    await writeFile(job.path, job.text);
    await utimes(job.path, job.mtime / 1000, job.mtime / 1000);
    bytesWritten += job.text.length;
  });
  // A folder holds the newest of its files' times, as the disk would have it after those files were made.
  const newest = new Map<string, number>();
  for (const job of jobs) {
    const dir = job.path.slice(0, job.path.lastIndexOf('/'));
    newest.set(dir, Math.max(newest.get(dir) ?? 0, job.mtime));
  }
  await inPool([...newest], async ([dir, mtime]) => await utimes(dir, mtime / 1000, mtime / 1000));
  const byNewest = (kind: string): readonly string[] =>
    jobs
      .filter(job => (kind === 'claude' ? job.home === claudeHome : job.home === codexHome))
      .sort((a, b) => b.mtime - a.mtime)
      .map(job => job.relative);
  return { claudeHome, codexHome, claudePaths: byNewest('claude'), codexPaths: byNewest('codex'), files, bytesWritten };
}

/** An exchange repeated, with distinct text each time, until it is at least `bytes` long (a file's own exchange when `bytes` is absent). */
function padded(
  exchange: (n: number, cwd: string, at: number) => string,
  n: number,
  cwdBase: string,
  at: number,
  bytes: number | undefined,
): string {
  const cwd = `${cwdBase}-${n % 40}`;
  const first = exchange(n, cwd, at);
  if (bytes === undefined) return first;
  const parts = [first];
  let size = first.length;
  for (let round = 1; size < bytes; round += 1) {
    const more = exchange(n + round * 1_000_003, cwd, at + round * 1000);
    parts.push(more);
    size += more.length;
  }
  return parts.join('');
}

/**
 * One BIG Claude transcript of `bytes`, made by streaming records (never held whole). With `sparse`, only its first and last
 * records are written and the middle is a hole, so a 1 GiB file costs a few hundred KiB of disk: the index reads a file's two ends
 * and never its middle, which is what this stands in for. Returns the path (relative to the Claude home) and the bytes really written.
 */
export async function writeBigTranscript(
  claudeHome: string,
  name: number,
  bytes: number,
  options: { readonly sparse: boolean; readonly nowMs: number },
): Promise<{ readonly relative: string; readonly bytesWritten: number }> {
  const relative = `projects/-work-big/${idOf(name)}.jsonl`;
  const path = join(claudeHome, relative);
  await mkdir(join(claudeHome, 'projects/-work-big'), { recursive: true });
  const block = (round: number): string =>
    claudeExchange(name, '/work/big', options.nowMs - 3_600_000 + round * 1000).repeat(8);
  const handle = await open(path, 'w');
  let written = 0;
  try {
    if (!options.sparse) {
      for (let round = 0; written < bytes; round += 1) {
        const text = block(round);
        await handle.write(text);
        written += text.length;
      }
    } else {
      const ends = 320 * 1024;
      let head = '';
      for (let round = 0; head.length < ends; round += 1) head += block(round);
      let tail = '';
      for (let round = 1_000_000; tail.length < ends; round += 1) tail += block(round);
      await handle.truncate(bytes);
      await handle.write(head, 0);
      await handle.write(tail, bytes - tail.length);
      written = head.length + tail.length;
    }
  } finally {
    await handle.close();
  }
  await utimes(path, options.nowMs / 1000, options.nowMs / 1000);
  return { relative, bytesWritten: written };
}

/** Appends one exchange to a Claude transcript (what a running CLI does), moving its modification time to now. */
export async function appendClaude(claudeHome: string, relative: string, n: number, nowMs: number): Promise<void> {
  await appendFile(join(claudeHome, relative), claudeExchange(n, '/work/appended', nowMs));
}

export const BIG_SMALL_BYTES = 100 * 1024 * 1024;
export const BIG_LARGE_BYTES = GIB;
