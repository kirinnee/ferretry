/**
 * THE PROBE RUNNER (E12). Runs ONE probe of an APPROVED watch and answers an `Observation`: what Part D's rules judge. It
 * takes an `ApprovedWatch` and nothing else, so an unapproved spec has no way in (rule 1).
 *
 * A command or http probe is a child of the daemon started AS THE LEAD (rule 2): in the lead's work folder, its argv wrapped
 * by Terminals' Placement into the lead's own limits slice, with `forFerret` set. Its environment is the kernel's SEALED one
 * (rule 3): the allowlist of nine names and nothing the daemon or the spec holds. It is killed at `timeoutSec`, its output is
 * capped, and the text kept is clipped (rule 4). A probe that cannot start is an `error` observation (Part D then says
 * "probe failed"), never an exception: a watch must not fall silent because a probe could not run.
 */
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { Clock, RootHandle, SpawnPort } from '@ferretry/kernel/contract';
import { requestDigest } from '@ferretry/kernel/worker-db';
import { milliseconds, type Result } from '@ferretry/std';
import { MAX_OBSERVATION_TEXT, type Observation, type Probe } from '../../../contract/index.ts';
import type { ApprovedWatch } from './approval.ts';
import { type Clipped, clipHead, clipTail } from './clip.ts';

/** The most a probe's output keeps before the child is killed (rule 4). */
const MAX_PROBE_BYTES = 1024 * 1024;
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
  ): Promise<Result<{ readonly text: string; readonly value?: number }, string>>;
}

export interface ProbeDeps {
  readonly spawn: SpawnPort;
  readonly clock: Clock;
  /** Terminals' Placement: the argv to exec so `command` runs inside the ferret's limits. An error means: do not start it. */
  readonly place: (ferret: FerretId, command: readonly string[]) => Promise<Result<readonly string[], string>>;
  /** The lead's own work folder, as a fenced root handle. */
  readonly work: (ferret: FerretId) => RootHandle;
  readonly github: GithubReader | undefined;
}

export interface ProbeRun {
  readonly observation: Observation;
  /** When the probe began, for the "finished within its timeout" rule. */
  readonly startedAtMs: number;
}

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
          return await this.child(approved.lead, ['sh', '-c', probe.target], probe, signal, finish, 'tail');
        case 'http':
          return await this.child(approved.lead, httpArgv(probe), probe, signal, finish, 'http');
        case 'file':
          return await this.file(approved.lead, probe, finish);
        case 'github':
          return await this.github(probe, signal, finish);
      }
    } catch {
      // Whatever went wrong inside the runner (a root that refuses, a spawn that throws) is a failed probe, never a crash.
      return finish('error');
    }
  }

  private async child(
    lead: FerretId,
    argv: readonly string[],
    probe: Probe,
    signal: AbortSignal,
    finish: (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun,
    clip: 'tail' | 'http',
  ): Promise<ProbeRun> {
    const folder = this.deps.work(lead).resolve('');
    if (!folder.ok) return finish('error');
    const placed = await this.deps.place(lead, argv);
    if (!placed.ok || placed.value.length === 0) return finish('error');
    const [program, ...args] = placed.value as readonly [string, ...string[]];
    const result = await this.deps.spawn.run(program, args, {
      cwd: folder.value,
      sealed: true,
      forFerret: lead,
      timeout: milliseconds(probe.timeoutSec * 1000),
      signal,
      maxBytes: MAX_PROBE_BYTES,
      allowTruncated: true,
    });
    if (result.exitCode === null) return finish('timeout');
    if (clip === 'http') {
      // curl's own exit codes: 28 is its --max-time. Anything else non-zero is a probe that could not read the URL.
      if (result.exitCode === 28) return finish('timeout');
      if (result.exitCode !== 0) return finish('error');
      const marker = result.stdout.lastIndexOf('\n');
      const status = Number(result.stdout.slice(marker + 1).trim());
      if (!Number.isInteger(status)) return finish('error');
      return finish('ok', decide(clipHead(result.stdout.slice(0, Math.max(0, marker))), { value: status }));
    }
    const text = result.stderr === '' ? result.stdout : `${result.stdout}\n${result.stderr}`;
    return finish('ok', decide(clipTail(text), { exitCode: result.exitCode }));
  }

  private async file(
    lead: FerretId,
    probe: Probe,
    finish: (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun,
  ): Promise<ProbeRun> {
    const root = this.deps.work(lead);
    const path = root.resolve(probe.target);
    if (!path.ok) return finish('error');
    const stat = await root.stat(path.value);
    if (stat === undefined || stat.kind !== 'file' || stat.size > MAX_PROBE_FILE_BYTES) return finish('error');
    const text = await root.readText(path.value, MAX_PROBE_FILE_BYTES);
    return finish('ok', decide(clipTail(text), {}));
  }

  private async github(
    probe: Probe,
    signal: AbortSignal,
    finish: (status: Observation['status'], rest?: Omit<Observation, 'at' | 'status'>) => ProbeRun,
  ): Promise<ProbeRun> {
    if (this.deps.github === undefined) return finish('error');
    const read = await this.deps.github.read(probe.target, signal);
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
