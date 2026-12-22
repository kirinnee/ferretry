import { milliseconds } from '@ferretry/std';
import {
  BUS_LIMITS,
  type BuildHash,
  type BusCloseCode,
  type BusPeer,
  type HostToProcessFrame,
  type ProcessEpoch,
  type ProcessIdentity,
  type ProcessInstance,
  type ProcessState,
  type ProcessStatus,
  type SendableApi,
} from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Cancel, Clock } from '../../../contract/ports/clock.ts';
import {
  BusEngine,
  FramedTransport,
  parkedPeer,
  type ByteLink,
  type EngineMethod,
  type RawHandler,
} from '../../../bus/index.ts';
import { backoffMs, HostedBudget, PARKED_RETRY_MS, type RunEnd } from './budget.ts';
import { confineHostMethods, grantsFor, hostMethodsFor, type OwnerDeclaration } from './grants.ts';
import { admitHello, type Launched } from './hello.ts';
import { closedPeer } from './closed-peer.ts';
import type { HostedKind } from './kinds.ts';
import type { Confinement, LaunchPlan } from './launch.ts';

/** A pipe may close just before exit delivers the real code; a disconnected live child gets only this grace. */
const PIPE_EXIT_GRACE_MS = 1_000;

/** One started process, as the supervisor sees it: the bytes to and from it, when it is gone, and a way to end it. */
export interface HostedChild {
  readonly link: ByteLink;
  /** Resolves once, with the exit code or the signal name. */
  readonly exited: Promise<number | string>;
  /** Ends it now (SIGKILL). Safe after it has exited. */
  kill(): void;
}

/** The independent host-side proof, separate from the build claimed by the child's hello. */
export type ExecutableCheck =
  | { readonly kind: 'verified'; readonly sha256: BuildHash }
  | { readonly kind: 'gap'; readonly sentence: string }
  | { readonly kind: 'refused'; readonly sentence: string };

/** Checks the exact hosted executable in a plan against the running daemon's cached executable hash. */
export interface ExecutableVerifier {
  verify(plan: LaunchPlan): Promise<ExecutableCheck>;
}

/** The port that checks and starts a process from a plan. A rejection means it could not be started. */
export interface HostedSpawn extends ExecutableVerifier {
  start(plan: LaunchPlan): Promise<HostedChild>;
}

/** The contract's status, and how the process is confined: the doctor reads the sentence of an unconfined one here. */
export interface HostedStatus extends ProcessStatus {
  /** From the plan of the latest start; absent until one has been planned. */
  readonly confinement?: Confinement;
  /** Independent executable verification, or the declared development gap; absent before the first check. */
  readonly buildCheck?: ExecutableCheck;
}

export interface SupervisorOptions {
  readonly kind: HostedKind;
  readonly owner: PluginId;
  readonly instance: ProcessInstance;
  /** The hash of the program started: this build of `fyd`. */
  readonly build: BuildHash;
  readonly clock: Clock;
  readonly spawn: HostedSpawn;
  /** The plan for one start (the confinement is probed there, so the supervisor never knows the platform). */
  readonly planFor: (launched: Launched) => Promise<LaunchPlan>;
  /** The state moved: the one door for "it is up" (take its peer) and "it is gone" (let go of it). Called after the change, once per change. */
  readonly onState?: (state: ProcessState) => void;
  /** What the owner's manifest allows this process, read at each start. */
  readonly declaration: () => OwnerDeclaration;
  /** What the host answers to the process's own requests (host methods). Nothing is answered by default. */
  readonly methods?: Readonly<Record<string, EngineMethod>>;
  readonly handlers?: Readonly<Record<string, RawHandler>>;
}

/**
 * THE SUPERVISOR of ONE hosted process (kind, owner and instance). It starts the program, runs the bus's host end over
 * its stdio, judges the hello, and decides what every end means: an end the host did not ask for is a crash against
 * the budget (`budget.ts`), and a crashed process is started again after a backoff, the old one having EXITED first
 * (S4: a new Tail host started while the old one was still being torn down died on a locked database). The third
 * crash in ten minutes PARKS it: it rests {@link PARKED_RETRY_MS} and is then tried again with a clean slate, for as long as
 * it takes; {@link HostedSupervisor.start} by the owner tries at once.
 *
 * It owns no policy about what the process does; `declaration` and the handlers come from the host's composition.
 */
export class HostedSupervisor {
  private readonly budget: HostedBudget;
  private current: ProcessState = 'stopped';
  private epoch = 0;
  private launched: Launched | undefined;
  private engine: BusEngine | undefined;
  private run: Run | undefined;
  private timer: Cancel | undefined;
  /** The confinement of the latest planned start (the sentence a doctor shows when limits are not enforced). */
  private confinement: Confinement | undefined;
  private buildCheck: ExecutableCheck | undefined;
  /** The start in flight, if any: a stop that arrives during it waits for it to notice. */
  private starting: Promise<void> | undefined;
  /** The owner's latest intent, including while a probe, spawn or exit is in flight. */
  private stopAsked = false;

  constructor(private readonly options: SupervisorOptions) {
    this.budget = new HostedBudget(() => options.clock.nowMs());
  }

  /** Starts it (the owner's yes). A parked process gets a clean slate; one already running is left alone. */
  async start(): Promise<void> {
    this.stopAsked = false;
    if (this.starting !== undefined) {
      await this.starting;
      if (this.stopAsked) return;
    }
    const ending = this.run;
    if (ending !== undefined && (ending.phase === 'ending' || ending.asked)) {
      // An explicit start replaces an ending run (or one already asked to end: a stop still draining), but cannot overlap the child it is replacing.
      this.stopAsked = false;
      await ending.finished;
      if (this.stopAsked) return;
      if (this.current === 'restarting') {
        this.timer?.();
        this.timer = undefined;
        this.move('stopped');
      }
    }
    if (this.current === 'parked') {
      this.timer?.();
      this.timer = undefined;
      this.budget.reset();
    } else if (this.current !== 'stopped') return;
    await this.launch();
  }

  /** Stops it on request: drain it, then end it once it has said it is done (or the drain ran out). Never counted. */
  async stop(): Promise<void> {
    this.stopAsked = true;
    this.timer?.();
    this.timer = undefined;
    if (this.starting !== undefined) {
      // Join the probe/spawn before inspecting the live run it may have produced.
      await this.starting;
      if (!this.stopAsked) return;
    }
    const run = this.run;
    if (run === undefined) {
      if (this.current !== 'parked') this.current = 'stopped';
      return;
    }
    if (run.asked) {
      await run.finished;
      return;
    }
    run.asked = true;
    this.move('draining');
    if (run.phase === 'ending') {
      await run.finished;
      return;
    }
    if (run.phase === 'pre-hello' || run.exitGrace !== undefined) this.finish(run, { cause: 'asked' });
    else {
      // `drain` closes the bus either way (`drained`), then the process is ended and waited for.
      await this.engine?.drain();
    }
    await run.finished;
  }

  /** The host end of the bus while a process is up, for requests and streams: `parked` and `closed` answer by themselves. */
  peer<Remote extends SendableApi<Remote>>(who: Parameters<BusEngine['peer']>[0]): BusPeer<Remote> {
    if (this.current === 'parked') return parkedPeer<Remote>();
    if (this.current !== 'up' || this.engine === undefined) return closedPeer<Remote>();
    return this.engine.peer<Remote>(who);
  }

  private move(next: ProcessState): void {
    if (this.current === next) return;
    this.current = next;
    try {
      this.options.onState?.(next);
    } catch {
      // A listener that throws is its own bug: it never stops the supervisor's own bookkeeping (a start, a restart, a park).
    }
  }

  status(): HostedStatus {
    const identity: ProcessIdentity = this.launched?.identity ?? {
      kind: this.options.kind.kind,
      owner: this.options.owner,
      instance: this.options.instance,
      epoch: 0 as ProcessEpoch,
    };
    const last = this.budget.lastExit;
    return {
      identity,
      state: this.current,
      budget: this.budget.state,
      ...(last === undefined ? {} : { lastExit: last }),
      ...(this.confinement === undefined ? {} : { confinement: this.confinement }),
      ...(this.buildCheck === undefined ? {} : { buildCheck: this.buildCheck }),
    };
  }

  // ─── one start ───────────────────────────────────────────────────────────────────────────────────────────────────

  private launch(): Promise<void> {
    this.stopAsked = false;
    const starting = this.begin().finally(() => {
      if (this.starting === starting) this.starting = undefined;
    });
    this.starting = starting;
    return starting;
  }

  private async begin(): Promise<void> {
    const { options } = this;
    // Monotone within this supervisor. Wall time seeds it, but there is no persisted counter: a daemon restart,
    // especially after wall-clock rollback, can reuse an epoch. Admission compares this child's private launch.
    this.epoch = Math.max(this.epoch + 1, options.clock.nowMs());
    const launched: Launched = {
      identity: {
        kind: options.kind.kind,
        owner: options.owner,
        instance: options.instance,
        epoch: this.epoch as ProcessEpoch,
      },
      build: options.build,
    };
    this.launched = launched;
    this.move('starting');
    let child: HostedChild;
    let declaration: OwnerDeclaration;
    try {
      declaration = options.declaration();
      const plan = await options.planFor(launched);
      this.confinement = plan.confinement;
      if (this.stopAsked) {
        this.settle({ cause: 'asked' });
        return;
      }
      this.buildCheck = await options.spawn.verify(plan);
      if (this.stopAsked) {
        this.settle({ cause: 'asked' });
        return;
      }
      if (this.buildCheck.kind === 'refused') {
        this.settle({ cause: 'build-refused', sentence: this.buildCheck.sentence });
        return;
      }
      child = await options.spawn.start(plan);
    } catch {
      // Could not even start: a crash like any other, so a program that never starts parks instead of looping.
      // Unless the owner stopped it meanwhile: then it is the stop that ended this start.
      this.settle(this.stopAsked ? { cause: 'asked' } : { cause: 'exit', code: 'not-started' });
      return;
    }
    if (this.stopAsked) {
      // Started after the owner said stop: end it, wait until it is gone, and settle as a stop (never a crash).
      child.kill();
      await child.exited;
      this.settle({ cause: 'asked' });
      return;
    }
    const run = new Run(child);
    this.run = run;
    const unwell = { said: false };
    const engine = new BusEngine({
      side: 'host',
      transport: new FramedTransport<HostToProcessFrame>(child.link, BUS_LIMITS.maxFrameBytes),
      clock: options.clock,
      admit: hello => {
        const admission = admitHello(hello, {
          launched,
          kind: options.kind,
          grants: grantsFor(declaration),
          hostMethods: hostMethodsFor(declaration),
          budget: this.budget.state,
          parked: this.budget.parked,
        });
        return admission;
      },
      ...confineHostMethods(declaration, options.methods ?? {}, options.handlers ?? {}),
      lanes: options.kind.lanes,
      hooks: {
        onUnwell: () => {
          unwell.said = true;
        },
        // Up is told once the welcome has been sent: a listener that calls the process at once reaches one that knows it is welcome.
        onAdmitted: () => {
          run.phase = 'up';
          this.move('up');
        },
      },
    });
    this.engine = engine;
    engine.onClosed(closed => {
      if (run.phase === 'ending') return;
      const end = endOf(closed.code, run.asked, unwell.said);
      // `ended` is the pipe closing: the exit that follows says why. Anything else ends the run now, and the process with it.
      if (end !== undefined) this.finish(run, end);
      else
        run.exitGrace = options.clock.after(milliseconds(PIPE_EXIT_GRACE_MS), () =>
          this.finish(run, { cause: 'exit', code: 'pipe-closed' }),
        );
    });
    void child.exited.then(code =>
      this.finish(run, run.asked ? { cause: 'asked' } : unwell.said ? { cause: 'unwell' } : { cause: 'exit', code }),
    );
    engine.start();
  }

  private finish(run: Run, end: RunEnd): void {
    if (run.phase === 'ending') return;
    run.phase = 'ending';
    run.exitGrace?.();
    this.engine?.close('ended');
    run.child.kill();
    void run.child.exited.then(() => {
      // A stop received during teardown wins over its earlier crash. Only this run can settle the supervisor.
      if (this.run === run) {
        this.run = undefined;
        this.settle(run.asked || this.stopAsked ? { cause: 'asked' } : end);
      }
      run.settleFinished();
    });
  }

  /** The run is over and its process gone: count it, then restart, park or stop. */
  private settle(end: RunEnd): void {
    const { next } = this.budget.record(end);
    this.engine = undefined;
    this.move(next);
    if (next !== 'restarting' && next !== 'parked') return;
    const wait = next === 'parked' ? PARKED_RETRY_MS : backoffMs(this.budget.state.crashes);
    this.timer = this.options.clock.after(milliseconds(wait), () => {
      this.timer = undefined;
      if (next === 'parked') this.budget.reset();
      void this.launch();
    });
  }
}

class Run {
  phase: 'pre-hello' | 'up' | 'ending' = 'pre-hello';
  asked = false;
  exitGrace: Cancel | undefined;
  readonly finished: Promise<void>;
  settleFinished!: () => void;

  constructor(readonly child: HostedChild) {
    this.finished = new Promise(resolve => {
      this.settleFinished = resolve;
    });
  }
}

/** What a bus close means for the budget, or `undefined` when the exit that follows will say. */
export function endOf(code: BusCloseCode, asked: boolean, unwell: boolean): RunEnd | undefined {
  if (asked) return { cause: 'asked' };
  if (unwell) return { cause: 'unwell' };
  switch (code) {
    case 'missed-beats':
      return { cause: 'missed-beats' };
    case 'overflow':
      return { cause: 'overflow' };
    case 'refused':
      return { cause: 'refused' };
    case 'too-large':
    case 'malformed':
      return { cause: 'broke-the-wire' };
    case 'drained':
      return { cause: 'asked' };
    case 'ended':
      return undefined;
  }
}
