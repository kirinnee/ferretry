import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpLaunch, AcpMcpServer, RunSpec } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildHandle, Clock, Log, Redaction, SpawnOptions, SpawnPort, StatePort } from '@ferretry/kernel/contract';
import { instantFromEpochMs, ok, type Instant, type Result } from '@ferretry/std';
import { PendingTurns, TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { AcpRunner } from '../../daemon/runner.ts';
import type { AcpRecord } from '../../contract/index.ts';

const AGENT = new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname;

export const FERRET = ferretId('f-acp-test');

/** What the fake agent is told to do (see `fixtures/fake-acp-agent.ts`). */
export interface Script {
  readonly session?: string;
  readonly newError?: boolean;
  readonly replay?: readonly unknown[];
  readonly stderr?: string;
  readonly prompts?: readonly Record<string, unknown>[][];
  /** Where the fake agent writes the pid of a descendant it leaves running (step `orphan`). */
  readonly orphanPid?: string;
}

/** A real child on the fake agent: a `ChildHandle` over `Bun.spawn`, the way the real kernel's spawn port hands one back. */
export function realStart(program: string, args: readonly string[], options?: SpawnOptions): ChildHandle {
  const child = Bun.spawn([program, ...args], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd as string }),
    ...(options?.ownGroup === true ? { detached: true } : {}),
  });
  return {
    pid: child.pid,
    stdout: child.stdout as ReadableStream<Uint8Array>,
    stderr: child.stderr as ReadableStream<Uint8Array>,
    write(chunk) {
      child.stdin.write(chunk);
      child.stdin.flush();
    },
    kill(signal) {
      const name = (signal ?? 'SIGTERM') as NodeJS.Signals;
      if (options?.ownGroup !== true) return child.kill(name);
      try {
        process.kill(-child.pid, name);
      } catch {
        child.kill(name);
      }
    },
    exited: child.exited.then(code => (child.signalCode === null ? code : null)),
    pipes: [],
    closePipes() {},
  };
}

/** The pieces of a `StatePort` the transcripts use, in memory. */
function memoryState(): StatePort {
  const files = new Map<string, unknown[]>();
  const touched = new Map<string, number>();
  const documents = new Map<string, unknown>();
  return {
    async read(_file: unknown, name?: string) {
      return { ok: true, value: documents.get(name ?? '') };
    },
    async write(_file: unknown, value: unknown, name?: string) {
      documents.set(name ?? '', value);
    },
    async remove(_file: unknown, name?: string) {
      documents.delete(name ?? '');
    },
    async append(_file: unknown, entry: unknown, name?: string) {
      const key = name ?? '';
      files.set(key, [...(files.get(key) ?? []), entry]);
      touched.set(key, touched.size + 1);
    },
    async tail(_file: unknown, options: { name?: string }) {
      return { records: files.get(options.name ?? '') ?? [], unreadable: 0 };
    },
    async list() {
      return [...files.keys()];
    },
    async stat(_file: unknown, name: string) {
      return files.has(name) ? { kind: 'file', modifiedMs: touched.get(name) ?? 0 } : undefined;
    },
  } as unknown as StatePort;
}

const realClock: Clock = {
  now: () => instantFromEpochMs(Date.now()) as Instant,
  nowMs: () => Date.now(),
  after: (delay, fn) => {
    const timer = setTimeout(fn, delay);
    return () => clearTimeout(timer);
  },
  every: (interval, fn) => {
    const timer = setInterval(fn, interval);
    return () => clearInterval(timer);
  },
  sleep: async delay => {
    await new Promise(resolve => setTimeout(resolve, delay));
  },
};

/** Waits (polling) until `done` holds or fails the test after `ms`. */
export async function until(done: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

export interface World {
  readonly runner: AcpRunner;
  readonly state: StatePort;
  readonly transcripts: TranscriptFiles;
  /** Every log line the runner wrote, as `level message {fields}` text. */
  readonly logLines: () => string;
  /** The fake agent's own log file: every method it received, and each permission answer it was given. */
  readonly logPath: string;
  /** Every method the fake agent received, in order. */
  readonly methods: () => Promise<readonly string[]>;
  /** What `session/new`, `resume` or `load` carried: the params the runner SENT. */
  readonly received: () => Promise<string>;
  readonly spec: (
    script?: Script,
    launch?: Partial<AcpLaunch>,
    command?: readonly string[],
    ferret?: typeof FERRET,
  ) => Promise<RunSpec>;
  /** A path inside this world's folder, for a file a test hands the fake agent. */
  readonly pathIn: (name: string) => string;
  readonly records: (ferret?: string) => Promise<readonly AcpRecord[]>;
  /** A second runner over the SAME transcripts and no live agents: this daemon after a restart. */
  readonly restarted: () => AcpRunner;
  readonly started: () => readonly string[];
  /** The pids of every child the runner has started. */
  readonly pids: () => readonly number[];
  readonly done: () => Promise<void>;
}

/** A runner over real fake-agent children, an in-memory state and a capturing log. `mcp` replaces the default resolver. */
export async function world(
  mcp?: (servers: readonly AcpMcpServer[]) => Promise<Result<readonly AcpMcpServer[], string>>,
): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), 'fy-acp-'));
  const lines: string[] = [];
  const spawned: string[] = [];
  const pids: number[] = [];
  let scripts = 0;
  const log: Log = {
    debug: () => undefined,
    info: (message, fields) => void lines.push(`info ${message} ${JSON.stringify(fields ?? {})}`),
    warn: (message, fields) => void lines.push(`warn ${message} ${JSON.stringify(fields ?? {})}`),
    error: (message, fields) => void lines.push(`error ${message} ${JSON.stringify(fields ?? {})}`),
    child() {
      return log;
    },
  };
  const spawn: SpawnPort = {
    run: async () => {
      throw new Error('no run');
    },
    runBytes: async () => {
      throw new Error('no runBytes');
    },
    start: (program, args, options) => {
      spawned.push([program, ...args].join(' '));
      const child = realStart(program, args, options);
      pids.push(child.pid);
      return child;
    },
  };
  const redaction: Redaction = { read: async fn => await fn({ text: (value: string) => value } as never) };
  const state = memoryState();
  const transcripts = new TranscriptFiles(state);
  const deps = {
    spawn,
    clock: realClock,
    redaction,
    log,
    transcripts,
    pending: new PendingTurns(state),
    mcp: async (_ferret: unknown, servers: readonly AcpMcpServer[]) =>
      mcp === undefined ? ok(servers) : await mcp(servers),
  };
  const runner = new AcpRunner(deps);
  const files = { log: join(dir, 'methods.ndjson'), received: join(dir, 'received.json') };
  await writeFile(files.log, '');
  return {
    runner,
    state,
    transcripts,
    logPath: files.log,
    logLines: () => lines.join('\n'),
    methods: async () =>
      (await readFile(files.log, 'utf8'))
        .split('\n')
        .filter(line => line.startsWith('{"method"'))
        .map(line => (JSON.parse(line) as { method: string }).method),
    received: async () => await readFile(files.received, 'utf8').catch(() => ''),
    pathIn: name => join(dir, name),
    spec: async (script = {}, launch = {}, command, ferret = FERRET) => {
      // The agent finds its script in its own working folder, so its command is the runner's real launch shape.
      const agentDir = join(dir, `agent-${scripts++}`);
      await mkdir(agentDir);
      await writeFile(join(agentDir, 'script.json'), JSON.stringify({ ...files, prompts: [], ...script }));
      return {
        ferret,
        command: command ?? ['env', process.execPath, AGENT, '--profile', 'acp'],
        cwd: fenced(agentDir),
        env: emptyChildEnvironment(),
        harness: 'fake-acp',
        acp: { mcpServers: [], resume: 'session/resume', permissions: 'ask', ...launch },
      };
    },
    records: async ferret => await runner.records(ferret ?? FERRET, 200),
    restarted: () => new AcpRunner(deps),
    started: () => spawned,
    pids: () => pids,
    done: async () => await rm(dir, { recursive: true, force: true }),
  };
}
