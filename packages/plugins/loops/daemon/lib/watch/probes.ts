/**
 * THE PROBE RUNNER (E12). Runs ONE probe of an APPROVED watch and answers an `Observation`: what Part D's rules judge. It
 * takes an `ApprovedWatch` and nothing else, so an unapproved spec has no way in (rule 1).
 *
 * A command or http probe is a child of the daemon started AS THE LEAD (rule 2): in the lead's work folder, its argv wrapped
 * by Terminals' Placement into the lead's own limits slice, with `forFerret` set. Its environment is the kernel's SEALED one
 * (rule 3): the allowlist of nine names and nothing the daemon or the spec holds. It is killed at `timeoutSec` (and only then is
 * the check a timeout), its output is READ AS A STREAM and only a rolling tail (and a head, for http) is held, so a log of any
 * size is read to its END without the child being killed for writing it, and the text kept is clipped (rule 4). A probe that cannot start is an `error` observation (Part D then says
 * "probe failed"), never an exception: a watch must not fall silent because a probe could not run.
 */
import { type FerretId, TERMINAL_NAME_ENV } from '@ferretry/core-ferrets/contract';
import {
  type ChildHandle,
  type Clock,
  PublicWebBusyError,
  type PublicWebPort,
  type RootHandle,
  type SpawnPort,
} from '@ferretry/kernel/contract';
import { requestDigest } from '@ferretry/kernel/worker-db';
import { milliseconds, type Result } from '@ferretry/std';
import { MAX_OBSERVATION_TEXT, type Observation, type Probe } from '../../../contract/index.ts';
import type { ApprovedWatch } from './approval.ts';
import { type Clipped, clipHead, clipTail } from './clip.ts';
import { isSecretLook, pageAddress } from './look.ts';

/** The largest body an http probe accepts (curl's `--max-filesize`; a bigger one is a failed probe). */
const MAX_PROBE_BYTES = 1024 * 1024;
/** What a stream keeps of a child's output: the LAST bytes of a command (a log's news is at its end), the first of a body. */
const KEEP_TAIL_BYTES = 64 * 1024;
const KEEP_HEAD_BYTES = 64 * 1024;
/** The guarded read of a page: its headers, and the longest it may take. Four such reads run on the whole machine and the Registry reads through them too, so a slow page gives its place back soon. */
const MAX_PAGE_HEADER_BYTES = 64 * 1024;
const LONGEST_PAGE_MS = 10_000;
/** An http reading's last line is the status: this much of the end is enough to find it. */
const STATUS_TAIL_BYTES = 256;
/** How long after the child is gone its pipes may stay open (a grandchild holding one) before they are given up. */
const PIPE_GRACE_MS = 1000;
/** A file larger than this is not read: the probe reports an error instead of reading a log whole. */
const MAX_PROBE_FILE_BYTES = 4 * 1024 * 1024;
/** How long past `timeoutSec` a child may take to be gone (the kernel's SIGTERM, then its hard kill). */
export const KILL_GRACE_MS = 3000;

/** What the github probe reads: wired by E8 (pulls checks by sha). Absent, a github watch is refused at start. */
export interface GithubReader {
  /** The current state of `owner/repo` (or one pull request), as text and a number when it has one. */
  read(
    target: string,
    signal: AbortSignal,
    /** The ferret whose project the read goes through. */
    lead: FerretId,
    /** A person said yes to this watch: with the setting at "ask" it reads too. A watch its ferret started alone reads only at "on". */
    asOwner?: boolean,
  ): Promise<Result<{ readonly text: string; readonly value?: number }, string>>;
  /** A sentence when the target can NEVER be read (not owner/repo#12, reading switched off, no project): the start is refused with it and nobody is asked. */
  refusal?(target: string, lead: FerretId): Promise<string | undefined>;
}

export interface ProbeDeps {
  readonly spawn: SpawnPort;
  /** What a command run for this ferret is called, so a start in it is that ferret's (docs/pack-mode.md). */
  readonly commandName: (ferret: FerretId) => string;
  readonly clock: Clock;
  /** Terminals' Placement: the argv to exec so `command` runs inside the ferret's limits. An error means: do not start it. */
  readonly place: (ferret: FerretId, command: readonly string[]) => Promise<Result<readonly string[], string>>;
  /** The lead's own work folder, as a fenced root handle. */
  readonly work: (ferret: FerretId) => RootHandle;
  /**
   * Asked DIRECTLY before a launch or a read, with the folder the run is about to use: is this still the watch, the start, the lead
   * and the folder the owner approved? Anything else, or a question that cannot be answered, is `false` and nothing runs. `look`: only the bounded look of
   * `look.ts` may go out: a file that is no secret by its REAL name, a page through the kernel's guarded public reads. Never a child.
   */
  readonly confirm: (approved: ApprovedWatch, folder: string) => Promise<'free' | 'look' | false>;
  /** Public pages only: every hop's name is resolved once, all its addresses must be public, and it connects to what was checked. */
  readonly web: PublicWebPort;
  readonly github: GithubReader | undefined;
}

export interface ProbeRun {
  readonly observation: Observation;
  /** When the probe began, for the "finished within its timeout" rule. */
  readonly startedAtMs: number;
  /** Nothing was looked at, for the machine had no room for it: no check, and no failed one. It is asked again at the next look of the timer. */
  readonly noRoom?: true;
}

type Finish = (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun;

const NUMBER = /^[+-]?\d+(?:\.\d+)?$/u;

/** The number a threshold rule reads from text: the last non-empty line, when that line is only a number. */
export const lastNumber = (text: string): number | undefined => {
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = (lines[index] as string).trim();
    if (line === '') continue;
    if (!NUMBER.test(line)) return undefined;
    const value = Number(line);
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
};

const decide = (clipped: Clipped, extra: { exitCode?: number; value?: number }): Omit<Observation, 'at' | 'status'> => {
  const value = extra.value ?? lastNumber(clipped.text);
  return {
    ...(extra.exitCode === undefined ? {} : { exitCode: extra.exitCode }),
    ...(value === undefined ? {} : { value }),
    text: clipped.text,
    ...(clipped.truncated ? { truncated: true } : {}),
    fingerprint: requestDigest(clipped.text),
  };
};

/** The first and last bytes of a stream, and how many there were: all that is held of an unbounded output. */
interface Drained {
  readonly head: Uint8Array;
  readonly tail: Uint8Array;
  readonly total: number;
}

const joined = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/**
 * Reads a stream to its end holding only `headCap` bytes from the start and a rolling `tailCap` from the end: memory is
 * bounded however much the child writes, and nothing makes the child stop writing. `view` is what has been read so far.
 */
const collect = (stream: ReadableStream<Uint8Array>, headCap: number, tailCap: number) => {
  const reader = stream.getReader();
  const head: Uint8Array[] = [];
  let headHeld = 0;
  let chunks: Uint8Array[] = [];
  let held = 0;
  let total = 0;
  const done = (async () => {
    try {
      for (;;) {
        const { done: finished, value } = await reader.read();
        if (finished) return;
        total += value.length;
        if (headHeld < headCap) {
          const part = value.subarray(0, headCap - headHeld);
          head.push(part);
          headHeld += part.length;
        }
        chunks.push(value);
        held += value.length;
        // Whole chunks that no longer reach into the last `tailCap` bytes are dropped.
        while (chunks.length > 1 && held - (chunks[0] as Uint8Array).length >= tailCap) {
          held -= (chunks.shift() as Uint8Array).length;
        }
      }
    } catch {
      // a stream that errors ends the reading: what was read is what there is
    }
  })();
  return {
    done,
    cancel: () => {
      void reader.cancel().catch(() => undefined);
    },
    view: (): Drained => {
      const all = joined(chunks);
      chunks = [all];
      return { head: joined(head), tail: all.subarray(Math.max(0, all.length - tailCap)), total };
    },
  };
};

/** UTF-8 text from the END of a stream: a cut that lands inside a character starts after it. */
const decodeTail = (bytes: Uint8Array, cut: boolean): string => {
  let from = 0;
  if (cut) while (from < bytes.length && from < 4 && ((bytes[from] as number) & 0xc0) === 0x80) from += 1;
  return new TextDecoder().decode(bytes.subarray(from));
};

interface ChildEnd {
  readonly exitCode: number;
  /** Our own deadline ran out. */
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly out: Drained;
  readonly err: Drained;
}

export class ProbeRunner {
  constructor(private readonly deps: ProbeDeps) {}

  async run(approved: ApprovedWatch, signal: AbortSignal): Promise<ProbeRun> {
    const startedAtMs = this.deps.clock.nowMs();
    const { probe } = approved.spec;
    const finish = (status: Observation['status'], rest: Omit<Observation, 'at' | 'status'> = {}): ProbeRun => ({
      startedAtMs,
      observation: { at: this.deps.clock.now(), status, ...rest },
    });
    try {
      switch (probe.kind) {
        case 'command':
          return await this.child(approved, ['sh', '-c', probe.target], probe, signal, finish, 'tail');
        case 'http':
          return await this.page(approved, probe, signal, finish);
        case 'file':
          return await this.file(approved, probe, signal, finish);
        case 'github':
          return await this.github(probe, signal, finish, approved.lead, !approved.alone);
      }
    } catch {
      // Whatever went wrong inside the runner (a root that refuses, a spawn that throws) is a failed probe, never a crash.
      return finish('error');
    }
  }

  /** A page: `curl` as the lead, or, for a watch that stands only as a look, the kernel's guarded read. */
  private async page(approved: ApprovedWatch, probe: Probe, signal: AbortSignal, finish: Finish): Promise<ProbeRun> {
    const folder = this.deps.work(approved.lead).resolve('');
    if (!folder.ok || signal.aborted) return finish('error');
    // `child` asks again right before it starts, and starts on `free` alone.
    const stands = await this.deps.confirm(approved, folder.value);
    if (stands === 'free') return await this.child(approved, httpArgv(probe), probe, signal, finish, 'http');
    if (stands === false || signal.aborted) return finish('error');
    const got = await this.deps.web
      .get(pageAddress(probe.target), {
        maxBytes: MAX_PROBE_BYTES,
        maxHeaderBytes: MAX_PAGE_HEADER_BYTES,
        timeoutMs: Math.min(LONGEST_PAGE_MS, probe.timeoutSec * 1000),
        // As `curl` asks: a page may answer another one with something else.
        accept: '*/*',
      })
      .catch((error: unknown) => {
        if (error instanceof PublicWebBusyError) return undefined;
        throw error;
      });
    if (got === undefined) return { ...finish('error'), noRoom: true };
    if (signal.aborted) return finish('error');
    return finish('ok', decide(clipHead(new TextDecoder().decode(got.body)), { value: got.status }));
  }

  private async child(
    approved: ApprovedWatch,
    argv: readonly string[],
    probe: Probe,
    signal: AbortSignal,
    finish: (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun,
    clip: 'tail' | 'http',
  ): Promise<ProbeRun> {
    const { lead } = approved;
    const folder = this.deps.work(lead).resolve('');
    if (!folder.ok) return finish('error');
    const placed = await this.deps.place(lead, argv);
    if (!placed.ok || placed.value.length === 0) return finish('error');
    // The last question before the launch (the preparation above awaited): the same watch, start, lead and folder, and no stop since.
    // Nothing awaits between this answer and `start`, so what was confirmed is what runs.
    // A command or `curl` starts on `free` alone: a look is no child.
    if (signal.aborted || (await this.deps.confirm(approved, folder.value)) !== 'free') return finish('error');
    if (signal.aborted) return finish('error');
    const [program, ...args] = placed.value as readonly [string, ...string[]];
    const handle = this.deps.spawn.start(program, args, {
      cwd: folder.value,
      sealed: true,
      // A check the ferret chose alone gets the one harmless mark (its own id, no key): `fy` in it then says the credential is missing and sends nothing,
      // instead of taking itself for the person at the machine.
      // And a closed GitHub configuration, as a ferret's own pane has: no login of the person's `gh` can be reached from a check chosen alone (the home stays as in the
      // pane, so a cache or a tool's own settings work).
      // One a person said yes to is run as theirs, but for a start: that is the lead's, for the script behind a yes can be another one by now.
      env: approved.alone
        ? { FY_SESSION_ID: lead, GH_CONFIG_DIR: '/dev/null/closed' }
        : { [TERMINAL_NAME_ENV]: this.deps.commandName(lead) },
      forFerret: lead,
      // The child leads its own group: a kill reaches what it started, so a timed-out probe leaves nothing behind.
      ownGroup: true,
    });
    const end = await this.watchChild(handle, probe.timeoutSec, signal, clip === 'http');
    // The time ran out, or a stop asked: that is the ONLY way a probe is a timeout.
    if (end.timedOut) return finish('timeout');
    if (end.aborted) return finish('error');
    const { exitCode } = end;
    if (clip === 'http') {
      // curl's own exit codes: 28 is its --max-time. Anything else non-zero is a probe that could not read the URL.
      if (exitCode === 28) return finish('timeout');
      if (exitCode !== 0) return finish('error');
      const whole = end.out.total <= KEEP_HEAD_BYTES;
      const tail = new TextDecoder().decode(end.out.tail);
      const marker = tail.lastIndexOf('\n');
      const status = Number(tail.slice(marker + 1).trim());
      if (marker < 0 || !Number.isInteger(status)) return finish('error');
      const body = new TextDecoder().decode(end.out.head);
      // A body that fit is cut at the status line; a bigger one is its first bytes, whose end is not the status line.
      const text = whole ? body.slice(0, Math.max(0, body.lastIndexOf('\n'))) : body;
      const clipped = clipHead(text);
      return finish('ok', decide({ text: clipped.text, truncated: clipped.truncated || !whole }, { value: status }));
    }
    // A signal that ended the child is not ITS verdict and not the time running out: 128 + n is what the kernel reports for one,
    // and a probe whose text was never produced is a failed probe that says so, never a quiet "all is well".
    if (exitCode > 128 && exitCode <= 128 + 64) return finish('error');
    const cut = end.out.total > end.out.tail.length || end.err.total > end.err.tail.length;
    const stdout = decodeTail(end.out.tail, end.out.total > end.out.tail.length);
    const stderr = decodeTail(end.err.tail, end.err.total > end.err.tail.length);
    const raw = stderr === '' ? stdout : `${stdout}\n${stderr}`;
    const clipped = clipTail(raw);
    return finish('ok', decide({ text: clipped.text, truncated: clipped.truncated || cut }, { exitCode }));
  }

  /**
   * Waits for a child and drains its output without ever stopping it for writing a lot. Our own deadline (`timeoutSec`) ends it
   * (SIGTERM, then SIGKILL a second later); a stop kills it at once; pipes a grandchild still holds a second after the child is
   * gone are given up. The deadline is the only thing that sets `timedOut`.
   */
  private async watchChild(
    handle: ChildHandle,
    timeoutSec: number,
    signal: AbortSignal,
    http: boolean,
  ): Promise<ChildEnd> {
    const out = collect(handle.stdout, http ? KEEP_HEAD_BYTES : 0, http ? STATUS_TAIL_BYTES : KEEP_TAIL_BYTES);
    const err = collect(handle.stderr, 0, KEEP_TAIL_BYTES);
    let timedOut = false;
    let aborted = false;
    const cancels: (() => void)[] = [];
    const kill = (name: string): void => {
      try {
        handle.kill(name);
      } catch {
        // already gone
      }
    };
    cancels.push(
      this.deps.clock.after(milliseconds(timeoutSec * 1000), () => {
        timedOut = true;
        kill('SIGTERM');
        cancels.push(this.deps.clock.after(milliseconds(PIPE_GRACE_MS), () => kill('SIGKILL')));
      }),
    );
    const onAbort = (): void => {
      aborted = true;
      kill('SIGKILL');
    };
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const exitCode = (await handle.exited) ?? -1;
      const gave = Promise.withResolvers<'late'>();
      cancels.push(this.deps.clock.after(milliseconds(PIPE_GRACE_MS), () => gave.resolve('late')));
      const drained = await Promise.race([
        Promise.all([out.done, err.done]).then(() => 'drained' as const),
        gave.promise,
      ]);
      if (drained === 'late') {
        // A grandchild holds the pipe: the group goes, and what was read is what there is.
        kill('SIGKILL');
        out.cancel();
        err.cancel();
      }
      return { exitCode, timedOut, aborted, out: out.view(), err: err.view() };
    } finally {
      signal.removeEventListener('abort', onAbort);
      for (const cancel of cancels) cancel();
    }
  }

  private async file(
    approved: ApprovedWatch,
    probe: Probe,
    signal: AbortSignal,
    finish: (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun,
  ): Promise<ProbeRun> {
    const root = this.deps.work(approved.lead);
    const folder = root.resolve('');
    const path = root.resolve(probe.target);
    if (!folder.ok || !path.ok) return finish('error');
    if (signal.aborted || (await this.deps.confirm(approved, folder.value)) === false) return finish('error');
    // The name the disk gives it: a link inside the folder may lead to a file whose own name says it holds a secret.
    const base = await root.realPath(folder.value);
    const real = await root.realPath(path.value);
    const secret = !real.startsWith(`${base}/`) || isSecretLook(base, real.slice(base.length + 1));
    const stat = await root.stat(path.value);
    if (stat === undefined || stat.kind !== 'file' || stat.size > MAX_PROBE_FILE_BYTES) return finish('error');
    // The last question again, directly before the read (the stat above awaited): a watch stopped or changed since is read by nobody.
    // Nothing awaits between this answer and the start of the read.
    const stands = signal.aborted ? false : await this.deps.confirm(approved, folder.value);
    if (stands === false || (stands === 'look' && secret)) return finish('error');
    // Cancelled while the approval was being confirmed: nothing is read.
    if (signal.aborted) return finish('error');
    // A look reads the very name that was judged: a link moved since leads nowhere.
    const text = await root.readText(stands === 'look' ? real : path.value, MAX_PROBE_FILE_BYTES);
    return finish('ok', decide(clipTail(text), {}));
  }

  private async github(
    probe: Probe,
    signal: AbortSignal,
    finish: (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun,
    lead: FerretId,
    asOwner: boolean,
  ): Promise<ProbeRun> {
    if (this.deps.github === undefined) return finish('error');
    const read = await this.deps.github.read(probe.target, signal, lead, asOwner);
    if (!read.ok) return finish('error');
    return finish(
      'ok',
      decide(
        clipHead(read.value.text.slice(0, MAX_OBSERVATION_TEXT)),
        read.value.value === undefined ? {} : { value: read.value.value },
      ),
    );
  }
}

/** The `curl` argv of an http probe (rule 5): no config file, http(s) only, no redirect, a time and a size bound, status last. */
export const httpArgv = (probe: Probe): readonly string[] => [
  'curl',
  '-q',
  '--silent',
  '--show-error',
  '--proto',
  '=http,https',
  '--max-redirs',
  '0',
  '--max-time',
  String(probe.timeoutSec),
  '--max-filesize',
  String(MAX_PROBE_BYTES),
  '--write-out',
  '\n%{http_code}',
  '--',
  probe.target,
];
