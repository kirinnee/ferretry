import { realClock } from './clock.ts';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpLaunch, AcpMcpServer, RunSpec } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, fenced, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { ChildHandle, Log, Redaction, SpawnOptions, SpawnPort, StatePort } from '@ferretry/kernel/contract';
import { ok, type Result } from '@ferretry/std';
import { ChildLedger, type ProcessGroups } from '../../daemon/adapters/children.ts';
import { hostProcessGroups } from '../../daemon/adapters/process-groups.ts';
import { PendingTurns, TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { type AcpDeps, AcpRunner } from '../../daemon/runner.ts';
import type { AcpRecord } from '../../contract/index.ts';

const AGENT = new URL('../fixtures/fake-acp-agent.ts', import.meta.url).pathname;

export const FERRET = ferretId('f-acp-test');

/** The executables the world's harness registers: the runtime and the fake agent's entry file. */
export const TRUSTED: readonly string[] = [process.execPath, AGENT];

/** What the fake agent is told to do (see `fixtures/fake-acp-agent.ts`). */
export interface Script {
  readonly session?: string;
  readonly newError?: boolean;
  readonly replay?: readonly unknown[];
  /** Replay a `session/load` sends after its answer: each update `after` ms from the request. */
  readonly lateReplay?: readonly { readonly after: number; readonly update: unknown }[];
  readonly stderr?: string;
  readonly prompts?: readonly Record<string, unknown>[][];
  /** Where the fake agent writes the pid of a descendant it leaves running (step `orphan`). */
  readonly orphanPid?: string;
  /** The numeric code the agent answers `session/new` with when `newError` is set (default `-32000`). */
  readonly newErrorCode?: number;
  /** The agent never answers `initialize`: a start stays in its handshake. */
  readonly holdInitialize?: boolean;
  /** What the agent re-sends on a resume: the entries numbered above the `lastSeq` it was given (all of them with `resendAll`). */
  readonly journal?: readonly { readonly seq: number; readonly update: unknown }[];
  readonly resendAll?: boolean;
  /** A permission request the agent asks during `session/resume` and waits on before it answers the handshake. */
  readonly resumePermission?: Record<string, unknown>;
  /** A file the agent writes its own `/proc/self/cgroup` to when it initializes. */
  readonly cgroup?: string;
  readonly models?: { readonly currentModelId?: string; readonly availableModels?: readonly unknown[] };
  readonly setAnswer?: 'echo' | 'empty' | 'other' | 'error';
  readonly setDelayMs?: number;
  /** The agent closes the way Ferretry's own does: it answers the running prompt cancelled and lives on this many ms (see the fake agent). */
  readonly closeLiveMs?: number;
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

/** The pieces of a `StatePort` the transcripts, the pending turn and the child ledger use, in memory. */
function memoryState(): StatePort {
  const files = new Map<string, unknown[]>();
  const touched = new Map<string, number>();
  const documents = new Map<string, unknown>();
  const key = (file: { readonly name: string }, name?: string): string => `${file.name}/${name ?? ''}`;
  const namesOf = (file: { readonly name: string }, from: Iterable<string>): string[] =>
    [...from].filter(entry => entry.startsWith(`${file.name}/`)).map(entry => entry.slice(file.name.length + 1));
  return {
    async read(file: { readonly name: string }, name?: string) {
      return { ok: true, value: documents.get(key(file, name)) };
    },
    async write(file: { readonly name: string }, value: unknown, name?: string) {
      documents.set(key(file, name), value);
    },
    async remove(file: { readonly name: string }, name?: string) {
      documents.delete(key(file, name));
    },
    async append(file: { readonly name: string }, entry: unknown, name?: string) {
      const at = key(file, name);
      files.set(at, [...(files.get(at) ?? []), entry]);
      touched.set(at, touched.size + 1);
    },
    async tail(file: { readonly name: string }, options: { name?: string; maxBytes?: number }) {
      // Like the real store: only the newest records that fit `maxBytes` are read.
      const all = files.get(key(file, options.name)) ?? [];
      const kept: unknown[] = [];
      let bytes = 0;
      for (const record of [...all].reverse()) {
        bytes += JSON.stringify(record).length + 1;
        if (options.maxBytes !== undefined && bytes > options.maxBytes) break;
        kept.unshift(record);
      }
      return { records: kept, unreadable: 0 };
    },
    /** Every record of a file, however large (the bounded `tail` is what a reader gets; this is what a test checks). */
    async records(file: { readonly name: string }, name?: string) {
      return { records: files.get(key(file, name)) ?? [], skipped: 0 };
    },
    async update(file: { readonly name: string }, fn: (current: unknown) => unknown, name?: string) {
      const current = documents.get(key(file, name));
      const next = fn(current);
      if (next !== current) documents.set(key(file, name), next);
      return { ok: true, value: next };
    },
    pathOf(file: { readonly name: string }, name?: string) {
      return `/state/acp/${file.name}/${name}`;
    },
    async list(file: { readonly name: string }) {
      return namesOf(file, [...files.keys(), ...documents.keys()]);
    },
    async stat(file: { readonly name: string }, name: string) {
      return files.has(key(file, name)) ? { kind: 'file', modifiedMs: touched.get(key(file, name)) ?? 0 } : undefined;
    },
  } as unknown as StatePort;
}

/** A process table with no process in it: the children of a daemon that ended took theirs with it. */
const NO_PROCESSES: ProcessGroups = { startOf: async () => undefined, killGroup: async () => false };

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
  /** A second runner over the SAME transcripts and no live agents: this daemon after a restart that took its children with it. */
  readonly restarted: () => AcpRunner;
  /**
   * The same, after a daemon that was killed OUTRIGHT: the old children still run (no stop hook ran), and this runner's boot sees the
   * real process table, so what the old one wrote down is what it can end.
   */
  readonly restartedAfterHardKill: () => AcpRunner;
  readonly started: () => readonly string[];
  /** The pids of every child the runner has started. */
  readonly pids: () => readonly number[];
  /** The card ids the runner wrote a security-log line for: a yes nobody gave. */
  readonly audits: () => readonly string[];
  /** Every pid a kill was asked of, one entry per `kill` call, in order. */
  readonly kills: () => readonly number[];
  readonly done: () => Promise<void>;
}

/** A runner over real fake-agent children, an in-memory state and a capturing log. `mcp` replaces the default resolver. */
export async function world(
  mcp?: (servers: readonly AcpMcpServer[]) => Promise<Result<readonly AcpMcpServer[], string>>,
  /** Values the kernel's Vault holds (a login, say) that the runner was NEVER handed as MCP data: the kernel masker hides each as `[vault]`. */
  vault: readonly string[] = [],
  /** Terminals' Placement port, as the daemon hands it to the runner: absent, a command runs as it is given. */
  place?: AcpDeps['place'],
  /** The kernel's masker is down: every read of it fails (a record is dropped, an extension answer is refused). */
  maskerDown = false,
  /** A masker of the test's own in place of the stand-in that hides `vault` values (the sliced-scope tests). */
  masker?: Redaction,
  /** Held agents: the pipes and journals the runner holds its agents with (see `held-pipes.ts`); absent, every agent is a child. */
  held?: AcpDeps['held'],
  /** The word of whoever keeps a ferret's work: absent, nothing is said and nothing is held. */
  rule?: AcpDeps['rule'],
  /** Terminals' end of all an agent started: absent, a stop ends the agent and its process group alone. */
  ends?: AcpDeps['ends'],
): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), 'fy-acp-'));
  const lines: string[] = [];
  const spawned: string[] = [];
  const pids: number[] = [];
  const killed: number[] = [];
  const audited: string[] = [];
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
      return {
        ...child,
        kill(signal) {
          killed.push(child.pid);
          child.kill(signal);
        },
      };
    },
  };
  const hide = (value: string): string => vault.reduce((out, secret) => out.split(secret).join('[vault]'), value);
  const redaction: Redaction = masker ?? {
    read: async fn => {
      if (maskerDown) throw new Error('masker down');
      return await fn({ text: hide } as never);
    },
  };
  const state = memoryState();
  // Retries in a few milliseconds, so a test of a failing disk does not wait for the daemon's pauses.
  const transcripts = new TranscriptFiles(realClock, state, redaction, { delaysMs: [10] });
  const deps = {
    spawn,
    clock: realClock,
    redaction,
    log,
    transcripts,
    pending: new PendingTurns(state),
    children: new ChildLedger(state, hostProcessGroups()),
    mcp: async (_ferret: unknown, servers: readonly AcpMcpServer[]) =>
      mcp === undefined ? ok(servers) : await mcp(servers),
    audit: (event: { readonly requestId: string }) => void audited.push(event.requestId),
    ...(place === undefined ? {} : { place }),
    ...(held === undefined ? {} : { held }),
    ...(rule === undefined ? {} : { rule }),
    ...(ends === undefined ? {} : { ends }),
  };
  const runner = new AcpRunner(deps);
  runner.trust(TRUSTED);
  const runnerOn = (children: ChildLedger): AcpRunner => {
    const next = new AcpRunner({ ...deps, children });
    next.trust(TRUSTED);
    return next;
  };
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
        acp: {
          mcpServers: [],
          resume: 'session/resume',
          permissions: 'ask',
          ...(held === undefined ? {} : { runsOn: true }),
          ...launch,
        },
      };
    },
    records: async ferret => await runner.records(ferret ?? FERRET, 200),
    restarted: () => runnerOn(new ChildLedger(state, NO_PROCESSES)),
    restartedAfterHardKill: () => runnerOn(deps.children),
    started: () => spawned,
    pids: () => pids,
    audits: () => audited,
    kills: () => killed,
    done: async () => await rm(dir, { recursive: true, force: true }),
  };
}
