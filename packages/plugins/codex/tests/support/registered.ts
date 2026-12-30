import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Harness, LaunchSpec, Runner, RunSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, KernelPorts, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import type { LoginsApi } from '@ferretry/plugin-logins/contract';
import { err, instantFromEpochMs, ok } from '@ferretry/std';
import { catalogSpawn, type Started } from './catalog-child.ts';
import { launchText } from './launch-text.ts';
import daemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';

export function registeredCodex(proxyStart?: SpawnPort['start'], clock?: KernelPorts['clock']) {
  const home = mkdtempSync(join(tmpdir(), 'fy-codex-r1-'));
  const oldHome = process.env.FY_HOME;
  process.env.FY_HOME = home;
  const files = new Map<string, string>();
  const reads: string[] = [];
  /** Every bounded read: `offset`/`length` windows only. */
  const windows: { path: string; offset: number; length: number }[] = [];
  const state = new Map<string, unknown>();
  /** A single file is keyed by its name; a collection's member by its file and the member's name. */
  const stateKey = (def: { name: string }, name?: string): string =>
    name === undefined ? def.name : `${def.name}/${name}`;
  const rootsUsed: { name: string; subfolder?: string }[] = [];
  const commands: RunSpec[] = [];
  /** Per launch, everything it says ({@link launchText}), read when it starts: the next start writes the file anew. */
  const texts: string[] = [];
  const ran = (spec: RunSpec): void => {
    commands.push(spec);
    texts.push(launchText(spec.command, file => files.get(file) ?? ''));
  };
  /** Every folder made (or narrowed) private through a root, as the kernel's ensurePrivateDirectory would. */
  const privateDirectories: string[] = [];
  let permissionMode = 'auto';
  let launchChannel = 'typed';
  let streaming = true;
  let live = true;
  /** The login Ferrets says the ferret is on, and the logins there are; absent, Logins is not on. */
  let ferretLogin: string | undefined;
  let logins: LoginsApi | undefined;
  let heldRead: { entered: () => void; release: Promise<void> } | undefined;
  const stopping: (() => void | Promise<void>)[] = [];
  let redactionFails = false;
  let sleepAction: (() => void) | undefined;
  let sleepFree = false;
  let nowMs = 0;
  let codexMissing = false;
  /** The version the located Codex prints; absent, it can be neither identified nor read. */
  let codexVersion: string | undefined;
  /** Every ferret home's `sessions` is a link into the history pool, so a launch is pooled (`CODEX_SQLITE_HOME`). */
  let sessionsPooled = false;
  /** The history pool is gone from now on (a record that says pooled can no longer be placed). */
  let poolLost = false;
  /** How a read of the launch record fails from now on: it answers not-ok, or it throws. */
  let stateReadBreaks: 'answers' | 'throws' | undefined;
  /** Every write of a state file but the rollouts binding fails from now on (and the fixture's state has no `remove`, so a clear fails too). */
  let stateWriteBreaks = false;
  const pool = `${home}/state/codex/history-pool`;
  /** Every `env …` child the harness ran (`codex queue`), and what the next one answers. */
  const queueRuns: { program: string; args: readonly string[]; env: unknown; timeout: unknown }[] = [];
  let queueAnswer: { exitCode: number | null; signal?: string | null; stdout: string; throws?: boolean } = {
    exitCode: 0,
    stdout: '',
  };
  const kicks: string[] = [];
  const catalogChildren: Started[] = [];
  const childSpawn = catalogSpawn(catalogChildren);
  const at = instantFromEpochMs(0);
  const base = `${home}/state/codex/agent-homes`;
  const root = (name: string, scope?: { subfolder?: string }): RootHandle => {
    rootsUsed.push({ name, subfolder: scope?.subfolder });
    const directory =
      name === 'agent-homes'
        ? `${base}${scope?.subfolder ? `/${scope.subfolder}` : ''}`
        : (scope?.subfolder ?? '/unavailable');
    const resolve = (relative: string) => {
      if (relative.split('/').includes('..')) return err('outside' as const);
      const path = relative.startsWith('/') ? relative : relative === '' ? directory : `${directory}/${relative}`;
      return path === directory || path.startsWith(`${directory}/`) ? ok(path as FencedPath) : err('outside' as const);
    };
    const names = (path: string) => [
      ...new Set(
        [...files.keys()]
          .filter(file => file.startsWith(`${path}/`))
          .map(file => file.slice(path.length + 1).split('/')[0] as string),
      ),
    ];
    const kindOf = (path: string) =>
      files.has(path) ? 'file' : [...files.keys()].some(file => file.startsWith(`${path}/`)) ? 'directory' : undefined;
    // Only what the Codex reader uses; the rest of the root port is never reached by these fixtures.
    const handle: Partial<RootHandle> = {
      name: name as RootHandle['name'],
      resolve,
      entries: async path =>
        names(path).map(leaf => ({
          name: leaf,
          kind: kindOf(`${path}/${leaf}`) ?? ('other' as const),
          size: files.get(`${path}/${leaf}`)?.length ?? 0,
          modified: at,
          mode: 0o600,
          links: 1,
        })),
      readText: async path => {
        reads.push(path);
        const text = files.get(path);
        if (text === undefined) throw new Error('missing');
        return text;
      },
      readBytes: async (path, limit) => {
        const held = heldRead;
        heldRead = undefined;
        if (held !== undefined) {
          held.entered();
          await held.release;
        }
        if (typeof limit !== 'object') throw new Error('discovery reads only windows');
        windows.push({ path, ...limit });
        const text = files.get(path);
        if (text === undefined) throw new Error('missing');
        return new TextEncoder().encode(text).slice(limit.offset, limit.offset + limit.length);
      },
      readTail: async (path, maxBytes) => {
        const text = files.get(path);
        if (text === undefined) throw new Error('missing');
        const bytes = new TextEncoder().encode(text);
        return { bytes: bytes.slice(Math.max(0, bytes.length - maxBytes)), size: bytes.length };
      },
      writeText: async (path, text) => {
        files.set(path, text);
      },
      list: async path => [
        ...new Set(
          [...files.keys()]
            .filter(file => file.startsWith(`${path}/`))
            .map(file => file.slice(path.length + 1).split('/')[0] as string),
        ),
      ],
      stat: async path =>
        files.has(path)
          ? { kind: 'file', size: files.get(path)?.length ?? 0, modified: at, mode: 0o600, links: 1 }
          : [...files.keys()].some(file => file.startsWith(`${path}/`))
            ? { kind: 'directory', size: 0, modified: at, mode: 0o700, links: 1 }
            : undefined,
      remove: async path => {
        files.delete(path);
      },
      lstat: async path => {
        if (name !== 'agent-homes') return undefined;
        return sessionsPooled && path.endsWith('/sessions')
          ? { kind: 'symlink', size: 0, modified: at, mode: 0o777, links: 1 }
          : undefined;
      },
      makeDirectory: async () => undefined,
      ensurePrivateDirectory: async path => {
        privateDirectories.push(path);
      },
    };
    return handle as RootHandle;
  };
  const jobs: { readonly id: string; readonly schedule: unknown; run(signal: AbortSignal): Promise<void> }[] = [];
  const warnings: string[] = [];
  const warningFields: unknown[] = [];
  const kernel = {
    identity: { binaries: { client: 'fy' } },
    lifecycle: {
      signal: new AbortController().signal,
      onStop: (fn: () => void | Promise<void>) => stopping.push(fn),
    },
    plugins: { inventory: () => [{ id: 'streaming', on: streaming }] },
    roots: {
      root,
      // Absent unless pooled, as before: a launch then goes on unpooled.
      historyPool: () => {
        if (!sessionsPooled || poolLost) throw new Error('no history pool');
        return root('history-pool', { subfolder: pool });
      },
    },
    jobs: { add: (job: (typeof jobs)[number]) => void jobs.push(job), kick: (id: string) => void kicks.push(id) },
    log: {
      warn: (message: string, fields?: unknown) => {
        warnings.push(message);
        warningFields.push(fields);
      },
      info: () => undefined,
      debug: () => undefined,
    },
    // One entry per declared file and name, as the kernel keeps them: two files never share a name's entry.
    state: {
      read: async (def: { name: string }, name?: string) => {
        if (stateReadBreaks === 'throws') throw new Error('the state cannot be read');
        return stateReadBreaks === 'answers' ? err('damaged' as const) : ok(state.get(stateKey(def, name)));
      },
      write: async (def: { name: string }, value: unknown, name?: string) => {
        if (stateWriteBreaks && def.name !== 'rollouts') throw new Error('the state cannot be written');
        state.set(stateKey(def, name), structuredClone(value));
      },
      version: async (def: { name: string }, name?: string) => {
        const held = state.get(stateKey(def, name));
        return held === undefined ? undefined : { size: JSON.stringify(held).length };
      },
    },
    config: {
      file: () => ({ permissionMode, searchPaths: [] }),
      fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }),
      collection: () => new Map(),
    },
    spawn: {
      start: (program: string, args: readonly string[], options: Parameters<SpawnPort['start']>[2]) =>
        proxyStart !== undefined && args[0] === 'app-server' && args[1] === 'proxy'
          ? proxyStart(program, args, options)
          : childSpawn.start(program, args, options),
      run: async (program: string, args: string[], options?: { timeout?: unknown; env?: unknown }) => {
        // A missing Codex is missing from the built-in install folders too: `test -x` finds no file there.
        if (program === 'test' && codexMissing) return { exitCode: 1, signal: null, stderr: '', stdout: '' };
        if (args[0] === 'queue') {
          queueRuns.push({ program, args, env: options?.env, timeout: options?.timeout });
          if (queueAnswer.throws === true) throw new Error('spawn failed');
          return {
            exitCode: queueAnswer.exitCode,
            signal: queueAnswer.signal ?? null,
            stderr: '',
            stdout: queueAnswer.stdout,
          };
        }
        const about: Record<string, string> = {
          realpath: '/opt/bin/codex',
          uname: 'Linux',
          stat: '1:2:100:2026-12-20 01:00:00.000000001 +0000:2026-12-20 01:00:00.000000002 +0000',
          '/opt/bin/codex': `codex-cli ${codexVersion ?? ''}`,
        };
        if (codexVersion !== undefined && about[program] !== undefined)
          return { exitCode: 0, signal: null, stderr: '', stdout: about[program] };
        return {
          exitCode: 0,
          signal: null,
          stderr: '',
          stdout:
            program === 'which'
              ? // Only Codex is found: no other `fy` lies anywhere, so a launch keeps its plain shape.
                codexMissing || !args.includes('codex')
                ? ''
                : '/opt/bin/codex\n'
              : program === 'printenv' && args[0] === 'HOME'
                ? '/fixture-owner\n'
                : '',
        };
      },
    },
    redaction: {
      read: async (fn: (scope: { text(s: string): string }) => unknown) => {
        if (redactionFails) throw new Error('redaction unavailable');
        return await fn({ text: s => s.replaceAll('fixture-sensitive', '[redacted]') });
      },
    },
    clock: clock ?? {
      now: () => at,
      nowMs: () => nowMs,
      after: () => () => undefined,
      sleep: async (_delay: unknown, signal?: AbortSignal) => {
        if (sleepFree) return;
        if (!signal?.aborted) {
          if (sleepAction === undefined) throw new Error('unexpected poll');
          sleepAction();
        }
      },
    },
  } as unknown as KernelPorts;
  const buildHalf = () => {
    const half = daemon.build?.({
      manifest,
      kernel,
      uses: {
        logins: { current: () => logins },
        ferrets: {
          current: () => ({ get: async () => ({ state: live ? 'working' : 'stopped', login: ferretLogin }) }),
        },
        runtimes: {
          current: () => ({
            catalog: async () => [
              { id: 'runtime', name: 'runtime', credential: { id: 'account' }, channel: { resolved: launchChannel } },
            ],
          }),
        },
      },
    } as never);
    if (half === undefined) throw new Error('missing daemon half');
    return half;
  };
  const build = () => buildHalf().hooks['harnesses:codex'] as Harness;
  const runner = {
    start: async (spec: RunSpec) => {
      ran(spec);
      return ok({ handle: '%1', startedAt: at });
    },
    resume: async (spec: RunSpec) => {
      ran(spec);
      return ok({ handle: '%1', startedAt: at });
    },
    stop: async () => undefined,
  } as unknown as Runner;
  const spec = (ferret = 'f1'): LaunchSpec =>
    ({
      ferret,
      home: `${base}/${ferret}`,
      folder: '/work/project',
      harness: 'codex',
      name: ferret,
      role: 'worker',
      instructions: [],
      parts: [],
    }) as unknown as LaunchSpec;
  return {
    holdNextRead: () => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      heldRead = { entered: entered.resolve, release: release.promise };
      return { entered: entered.promise, release: release.resolve };
    },
    live: (value: boolean) => {
      live = value;
    },
    /** Logins is on with these, and Ferrets says the ferret is on this one. */
    onLogin: (login: string | undefined, api: LoginsApi) => {
      ferretLogin = login;
      logins = api;
    },
    channel: (channel: 'typed' | 'protocol') => {
      launchChannel = channel;
    },
    streaming: (on: boolean) => {
      streaming = on;
    },
    stopDaemon: async () => {
      for (const stop of stopping.splice(0)) await stop();
    },
    build,
    buildHalf,
    jobs,
    kicks,
    catalogChildren,
    state,
    warnings,
    warningFields,
    files,
    reads,
    windows,
    rootsUsed,
    privateDirectories,
    commands,
    texts,
    queueRuns,
    /** What the next `env … codex queue` child answers. */
    answerQueue: (answer: typeof queueAnswer) => {
      queueAnswer = answer;
    },
    runner,
    spec,
    at,
    base,
    onSleep: (fn: () => void) => {
      sleepAction = fn;
    },
    /** The located Codex can be identified and prints this version. */
    codexPrints: (version: string) => {
      codexVersion = version;
    },
    /** Let the clock's sleep return at once (the catalog child's reaping grace sleeps). */
    freeSleep: () => {
      sleepFree = true;
    },
    /** `which codex` finds nothing, so the binary is not located. */
    /** The history pool's folder: a pooled ferret's rollouts are read from its `sessions`. */
    pool,
    /** The pool's SQLite folder, where a pooled launch points `CODEX_SQLITE_HOME`. */
    poolSqlite: `${pool}/sqlite`,
    /** Every ferret home's `sessions` is linked into the pool from now on. */
    poolSessions: () => {
      sessionsPooled = true;
    },
    /** The history pool can no longer be placed: a launch record that says pooled names nothing now. */
    losePool: () => {
      poolLost = true;
    },
    /** A read of any state file fails from now on, as the kernel answers a damaged file or throws. */
    breakStateRead: (how: 'answers' | 'throws') => {
      stateReadBreaks = how;
    },
    /** A write of any state file fails from now on, and so does removing one: a launch record can be neither kept nor cleared. */
    breakStateWrite: (broken = true) => {
      stateWriteBreaks = broken;
    },
    missingCodex: () => {
      codexMissing = true;
    },
    setNowMs: (ms: number) => {
      nowMs = ms;
    },
    mode: (mode: string) => {
      permissionMode = mode;
    },
    failRedaction: () => {
      redactionFails = true;
    },
    cleanup: () => {
      if (oldHome === undefined) delete process.env.FY_HOME;
      else process.env.FY_HOME = oldHome;
      rmSync(home, { recursive: true, force: true });
    },
  };
}
