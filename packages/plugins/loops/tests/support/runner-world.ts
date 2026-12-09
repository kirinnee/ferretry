/**
 * A whole runner over the REAL SQL (`memoryDb`, the schema the worker builds), a driven clock, config maps and a fake Ferrets
 * lifecycle that behaves as F0's does (a request id reserves one ferret and spawns at most one), with crash points so a test
 * can kill the daemon between any two steps of a start and boot a new runner on what was left.
 */
import type { FerretId, StartFailure, StartRequest } from '@ferretry/core-ferrets/contract';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import {
  type LoopFile,
  LoopFileSchema,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  LOOPS_CONFIG,
  type MachineLoopCeiling,
  MachineLoopCeilingSchema,
  type ProjectLoopSettings,
  ProjectLoopSettingsSchema,
} from '../../contract/index.ts';
import { Deadlines } from '../../daemon/runner/deadlines.ts';
import { Definitions } from '../../daemon/runner/definitions.ts';
import type { LoopEvent } from '../../daemon/runner/keys.ts';
import type { LoopEventSource, RunnerPorts } from '../../daemon/runner/ports.ts';
import { RunnerRepo } from '../../daemon/runner/repo.ts';
import { Runner } from '../../daemon/runner/runner.ts';
import { eventLoopsOf, SourcePoller } from '../../daemon/runner/sources.ts';
import { Starter } from '../../daemon/runner/starter.ts';
import { memoryDb } from './memory-db.ts';

/** The process dying. Thrown from a crash point; a test catches it, drops the runner and boots a new one. */
export class Crash extends Error {}

export type CrashPoint = 'before-reserve' | 'after-reserve' | 'before-start' | 'after-start';

class FakeLifecycle {
  readonly reservations = new Map<string, { digest: string; ferret: FerretId }>();
  /** Ferrets that really exist, by the request id that spawned them: a second start with the same id attaches to it. */
  readonly spawned = new Map<string, FerretId>();
  readonly starts: { request: StartRequest; origin: unknown; requestId: string }[] = [];
  readonly stops: { ferret: FerretId; how: 'polite' | 'now' }[] = [];
  crash: CrashPoint | undefined;
  failure: StartFailure | undefined;
  private minted = 0;

  private mint(): FerretId {
    this.minted += 1;
    return ferretId(`fy-run${String(this.minted)}`);
  }

  private maybeCrash(at: CrashPoint): void {
    if (this.crash === at) {
      this.crash = undefined;
      throw new Crash(at);
    }
  }

  reserve = async (requestId: string, digest: string) => {
    this.maybeCrash('before-reserve');
    const held = this.reservations.get(requestId);
    if (held !== undefined && held.digest !== digest) return err({ code: 'digest-mismatch' as const });
    const ferret = held?.ferret ?? this.mint();
    this.reservations.set(requestId, { digest, ferret });
    this.maybeCrash('after-reserve');
    return ok(ferret);
  };

  start = async (request: StartRequest, origin: unknown, call?: { requestId: string; digest?: string }) => {
    this.maybeCrash('before-start');
    this.starts.push({ request, origin, requestId: call?.requestId ?? '' });
    if (this.failure !== undefined) return err(this.failure);
    const requestId = call?.requestId ?? '';
    const reserved = this.reservations.get(requestId)?.ferret;
    if (reserved === undefined) throw new Error('a start with no reservation');
    this.spawned.set(requestId, reserved);
    this.maybeCrash('after-start');
    return ok(reserved);
  };

  stop = async (ferret: FerretId, how: 'polite' | 'now') => {
    this.stops.push({ ferret, how });
  };
}

export interface WorldOptions {
  readonly project?: Partial<ProjectLoopSettings>;
  readonly machine?: Partial<MachineLoopCeiling>;
  readonly sources?: readonly LoopEventSource[];
}

const BASE_FILE = {
  project: 'unfiled',
  title: 'Rounds',
  goal: 'Each PR reaches READY',
  runtime: 'claude-sonnet',
  brief: 'Review the PR named in the trigger.',
  on: { event: 'pr.opened' },
  tz: 'America/Los_Angeles',
  enabled: true,
};

export async function runnerWorld(options: WorldOptions = {}) {
  const clock = fixedClock('2026-12-09T17:00:00Z');
  const db = memoryDb(() => clock.nowMs());
  const repo = new RunnerRepo(db, () => clock.nowMs());
  const files = new Map<string, LoopFile | undefined>();
  const projects = new Map<string, ProjectLoopSettings | undefined>();
  const ceiling: { value: MachineLoopCeiling | undefined } = {
    value: options.machine === undefined ? undefined : MachineLoopCeilingSchema.parse(options.machine),
  };
  const config = {
    collection: (def: unknown) => (def === LOOP_PROJECTS_CONFIG ? projects : def === LOOPS_CONFIG ? files : new Map()),
    file: (def: unknown) => (def === LOOP_CEILING_CONFIG ? ceiling.value : undefined),
  } as never;
  const lifecycle = new FakeLifecycle();
  const usage = { up: true };
  const ended = new Set<string>();
  const costs = new Map<string, number | undefined>();
  const state = {
    gate: { open: true } as { open: true } | { open: false; reason: string },
    parked: null as number | null,
    costFails: false,
    folder: '/work/project' as string | undefined,
  };
  const warnings: string[] = [];
  const ports: RunnerPorts = {
    lifecycle,
    ferretEnded: async ferret => ended.has(ferret),
    costUsd: async ferret => {
      if (state.costFails) throw new Error('Usage is down');
      return costs.get(ferret);
    },
    parkedUntil: async () => state.parked,
    folderOf: async () => state.folder,
    zone: () => 'America/Los_Angeles',
    sources: options.sources ?? [],
    clock,
    log: { warn: message => warnings.push(message), error: message => warnings.push(message), info: () => undefined },
    bin: 'fy',
  };
  const definitions = new Definitions(repo, config);
  const build = () => {
    const starter = new Starter({ repo, ports, definition: loopId => definitions.of(loopId) });
    const runner = new Runner({
      repo,
      ports,
      definitions,
      usage,
      starter,
      deadlines: new Deadlines(repo, ports, usage),
      gate: async () => state.gate,
    });
    return { starter, runner };
  };
  let seq = 0;
  /** A loop with its file in effect and its row `on` (or `state`). Answers its id. */
  const addLoop = (overrides: Record<string, unknown> = {}, loopState = 'on'): string => {
    seq += 1;
    const slug = `loop-${String(seq)}`;
    const file = LoopFileSchema.parse({ ...BASE_FILE, ...overrides });
    files.set(slug, file);
    if (options.project !== undefined) projects.set(file.project, ProjectLoopSettingsSchema.parse(options.project));
    db.exec("INSERT INTO loops (slug, project, state, creator) VALUES (?, ?, ?, 'owner')", [
      slug,
      file.project,
      loopState,
    ]);
    return `L${String(seq)}`;
  };
  /** Lets every promise and timer the clock fired settle. */
  const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 20; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  };
  const rows = <T>(sql: string, params: readonly unknown[] = []) => db.rows<T>(sql, params);
  const first = build();
  return {
    clock,
    db,
    repo,
    files,
    projects,
    ceiling,
    lifecycle,
    ended,
    costs,
    state,
    usage,
    warnings,
    definitions,
    ports,
    runner: first.runner,
    starter: first.starter,
    /** A fresh runner and starter on what the database and the lifecycle kept: the daemon after a restart. */
    restart: build,
    poller: () => new SourcePoller(repo, ports, eventLoopsOf(repo, definitions)),
    addLoop,
    flush,
    rows,
    runs: () =>
      rows<{
        run_id: string;
        state: string;
        trigger_key: string;
        round: number;
        attempt: number;
        reason_class: string | null;
        ferret: string | null;
        outcome: string | null;
      }>('SELECT run_id, state, trigger_key, round, attempt, reason_class, ferret, outcome FROM runs ORDER BY seq'),
    event: (entity: string, name = 'pr.opened', eventId = entity): LoopEvent => ({
      source: 'pulls',
      eventId,
      name,
      entity,
      facts: {},
    }),
  };
}
