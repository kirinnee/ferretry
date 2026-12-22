import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

/** The repository this test file lives in: the gate under test is its own `release-guards.sh`. */
export const repository = join(import.meta.dir, '../..');

/** What one run of the gate said. */
export interface GateResult {
  readonly status: number;
  readonly err: string;
  readonly out: string;
}

/**
 * Runs the gate over a throwaway checkout WITHOUT blocking the test runner: the files that use it run their tests concurrently
 * (`describe.concurrent`), so the gate runs (each ~1.5 s of bash, yq and jq) overlap on the host's cores instead of queueing.
 * This is the exact run: one gate, one fixture. Use it when a test needs its own answer (a tree that must PASS, a status 0).
 */
export function gate(directory: string): Promise<GateResult> {
  // A fixture no test touched is the repository's own tree: every such question gets the one answer of one run.
  const { changes, shape } = changesOf(directory);
  if (changes?.size !== 0) return run(directory);
  const known = cleanRuns.get(shape);
  if (known !== undefined) return known;
  const started = run(directory);
  cleanRuns.set(shape, started);
  return started;
}

const cleanRuns = new Map<string, Promise<GateResult>>();

async function run(directory: string): Promise<GateResult> {
  const child = Bun.spawn(['bash', join(repository, 'scripts/validate/release-guards.sh'), '--root', directory], {
    env: process.env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { status, err, out };
}

/** One fixture that must be refused, and the sentence(s) its refusal must carry. */
interface Request {
  readonly directory: string;
  readonly messages: readonly string[];
  readonly settle: (result: GateResult) => void;
  readonly fail: (reason: unknown) => void;
  /** What it changed against the repository's own copy: relative path -> its text. Absent when it cannot be merged. */
  readonly changes: ReadonlyMap<string, string> | undefined;
  /** The file listing of the fixture: fixtures of one shape are the only ones that can share a run. */
  readonly shape: string;
  /** Per changed file, the jobs (or `<top>`: triggers, env, anything outside `jobs:`) its edit touches. */
  readonly jobs: ReadonlyMap<string, ReadonlySet<string>>;
}

interface Batch {
  readonly shape: string;
  readonly first: Request;
  readonly texts: Map<string, string>;
  readonly members: Request[];
  readonly messages: string[];
  readonly jobs: Map<string, Set<string>>;
}

/** Members of one gate run (the cost is the run, not the members; a message that lists many findings stays readable). */
const BATCH_LIMIT = 24;
/** A run starts once no request has come for this long (checking out a fixture takes tens of milliseconds, so tests that start together arrive spread out). */
const QUIET_MS = 150;
/** ... or once the first request has waited this long. */
const LONGEST_WAIT_MS = 1_500;

const workDirectory = mkdtempSync(join(tmpdir(), 'release-guards-kit-'));
process.on('exit', () => rmSync(workDirectory, { recursive: true, force: true }));
let counter = 0;
const fresh = (): string => join(workDirectory, `n${(counter += 1)}`);

const filesOf = (root: string, at = root): string[] =>
  readdirSync(at, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? filesOf(root, join(at, entry.name)) : [relative(root, join(at, entry.name))],
  );

/** Reads what a fixture changed in place; `undefined` for a fixture with a file the repository lacks or a workflow it dropped. */
function changesOf(directory: string): { changes: Map<string, string> | undefined; shape: string } {
  const files = filesOf(directory).sort();
  const changes = new Map<string, string>();
  for (const file of files) {
    const own = join(repository, file);
    if (!existsSync(own)) return { changes: undefined, shape: files.join('\n') };
    const text = readFileSync(join(directory, file), 'utf8');
    if (text !== readFileSync(own, 'utf8')) changes.set(file, text);
  }
  const workflows = readdirSync(join(repository, '.github/workflows')).map(name => `.github/workflows/${name}`);
  if (workflows.some(file => !files.includes(file))) return { changes: undefined, shape: files.join('\n') };
  return { changes, shape: files.join('\n') };
}

/** The job each line of a workflow belongs to (`<top>` outside the `jobs:` map). */
function jobsByLine(text: string): string[] {
  let inJobs = false;
  let job = '<top>';
  return text.split('\n').map(line => {
    if (/^\S/u.test(line)) {
      inJobs = /^jobs:/u.test(line);
      job = '<top>';
    } else if (inJobs) {
      const key = /^ {2}([^\s#:][^:]*):/u.exec(line);
      if (key) job = key[1] as string;
    }
    return job;
  });
}

/** The jobs an edit touches: the base lines its hunks replace or follow (`git diff --unified=0`). */
async function jobsTouched(file: string, variant: string): Promise<Set<string>> {
  const base = readFileSync(join(repository, file), 'utf8');
  const folder = fresh();
  mkdirSync(folder);
  writeFileSync(join(folder, 'variant'), variant);
  const child = Bun.spawn(
    ['git', 'diff', '--no-index', '--unified=0', join(repository, file), join(folder, 'variant')],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [diff] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  rmSync(folder, { recursive: true, force: true });
  const owner = jobsByLine(base);
  const touched = new Set<string>();
  for (const hunk of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gmu)) {
    const first = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let line = Math.max(first, 1); line <= Math.max(first, 1) + Math.max(count, 1) - 1; line += 1) {
      touched.add(owner[Math.min(line, owner.length) - 1] ?? '<top>');
    }
  }
  return touched.size === 0 ? new Set(['<top>']) : touched;
}

/** `git merge-file`: the three-way merge of two edits of one file, or `undefined` when they touch the same lines. */
async function merge(current: string, base: string, theirs: string): Promise<string | undefined> {
  const folder = fresh();
  mkdirSync(folder);
  writeFileSync(join(folder, 'ours'), current);
  writeFileSync(join(folder, 'base'), base);
  writeFileSync(join(folder, 'theirs'), theirs);
  const child = Bun.spawn(
    ['git', 'merge-file', '-p', join(folder, 'ours'), join(folder, 'base'), join(folder, 'theirs')],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [merged, status] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  rmSync(folder, { recursive: true, force: true });
  return status === 0 ? merged : undefined;
}

const overlaps = (a: readonly string[], b: readonly string[]): boolean =>
  a.some(left => b.some(right => left.includes(right) || right.includes(left)));

async function place(request: Request, batch: Batch): Promise<boolean> {
  if (batch.shape !== request.shape || batch.members.length >= BATCH_LIMIT) return false;
  if (overlaps(batch.messages, request.messages)) return false;
  for (const [file, jobs] of request.jobs) {
    const taken = batch.jobs.get(file);
    if (taken !== undefined && [...jobs].some(job => taken.has(job))) return false;
  }
  const next = new Map<string, string>();
  for (const [file, theirs] of request.changes ?? []) {
    const current = batch.texts.get(file);
    if (current === undefined) {
      next.set(file, theirs);
      continue;
    }
    const merged = await merge(current, readFileSync(join(repository, file), 'utf8'), theirs);
    if (merged === undefined) return false;
    next.set(file, merged);
  }
  for (const [file, text] of next) batch.texts.set(file, text);
  for (const [file, jobs] of request.jobs) batch.jobs.set(file, new Set([...(batch.jobs.get(file) ?? []), ...jobs]));
  batch.members.push(request);
  batch.messages.push(...request.messages);
  return true;
}

let pending: Request[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let firstAt: number | undefined;

async function flush(): Promise<void> {
  const requests = pending;
  pending = [];
  timer = undefined;
  firstAt = undefined;
  try {
    await pack(requests);
  } catch (reason) {
    for (const request of requests) request.fail(reason);
  }
}

async function pack(requests: readonly Request[]): Promise<void> {
  const batches: Batch[] = [];
  const solo: Request[] = [];
  for (const request of requests) {
    if (request.changes === undefined || request.changes.size === 0) {
      solo.push(request);
      continue;
    }
    let placed = false;
    for (const batch of batches) {
      if (await place(request, batch)) {
        placed = true;
        break;
      }
    }
    if (!placed) {
      const batch: Batch = {
        shape: request.shape,
        first: request,
        texts: new Map(request.changes),
        members: [request],
        messages: [...request.messages],
        jobs: new Map([...request.jobs].map(([file, jobs]) => [file, new Set(jobs)])),
      };
      batches.push(batch);
    }
  }
  if (process.env.FY_KIT_DEBUG === '1')
    console.error(
      `gate runs: ${solo.length} solo + ${batches.length} shared, for ${requests.length} fixtures; sizes ${batches.map(batch => batch.members.length).join(',')}`,
    );
  await Promise.all([
    ...solo.map(request => gate(request.directory).then(request.settle, request.fail)),
    ...batches.map(async batch => {
      const directory = fresh();
      cpSync(batch.first.directory, directory, { recursive: true });
      for (const [file, text] of batch.texts) {
        mkdirSync(dirname(join(directory, file)), { recursive: true });
        writeFileSync(join(directory, file), text);
      }
      const result = await gate(directory).catch((reason: unknown) => reason);
      for (const member of batch.members) {
        if (result instanceof Error) member.fail(result);
        else member.settle(result as GateResult);
      }
    }),
  ]);
}

/**
 * The gate's answer for a fixture that must be REFUSED, carrying each sentence in `messages`.
 *
 * Fixtures that break different lines of the workflows share one gate run: their edits are merged (`git merge-file`; two edits of
 * the same lines never merge, and no two edits of one job share a run), the gate prints every finding, and each test reads its own
 * sentence out of that one answer (a refusal with no sentence to look for is an error). A fixture
 * whose sentence another member of the run already expects (equal, or one inside the other) runs apart, so a finding cannot be
 * credited to the wrong edit. `FY_TEST_FULL=1` (the nightly run) gives every fixture its own gate, as before the sharing.
 */
export async function refusal(directory: string, messages: readonly string[]): Promise<GateResult> {
  if (messages.length === 0 || messages.some(message => message.length === 0)) {
    throw new Error(
      'a refusal names the finding it expects: with none, a shared gate run proves nothing for this fixture',
    );
  }
  if (process.env.FY_TEST_FULL === '1') return gate(directory);
  const { changes, shape } = changesOf(directory);
  const jobs = new Map<string, Set<string>>();
  for (const [file, variant] of changes ?? []) jobs.set(file, await jobsTouched(file, variant));
  return new Promise<GateResult>((settle, fail) => {
    pending.push({ directory, messages, settle, fail, changes, shape, jobs });
    firstAt ??= Date.now();
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void flush(), Math.max(0, Math.min(QUIET_MS, firstAt + LONGEST_WAIT_MS - Date.now())));
  });
}
