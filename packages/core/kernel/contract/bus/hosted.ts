import type { Clock, Cancel } from '../ports/clock.ts';
import type { RootsPort } from '../ports/roots.ts';
import type { SpawnPort } from '../ports/spawn.ts';
import type { WorkersPort } from '../ports/workers.ts';
import type { LinkAllowedFolder, LinkedPanes, LinkedStarted, LinkHostOffer } from '../host-link.ts';
import type { TailImplementation } from '../kernel.ts';
import type { BusEffect, BusPayload, BusPeer, BusRequestContext, LedgeredAnswer } from './api.ts';
import type { BusResult } from './errors.ts';
import type { HostApi } from './host-methods.ts';
import type { ProcessIdentity } from './identity.ts';
import type { StreamFrom, StreamVersion } from './streams.ts';

/**
 * A PROGRAM A HOSTED PROCESS RUNS (docs/process-bus.md "Hosted processes"): what a kind's `fyd <word>` does once it has
 * said hello. A package that owns a kind writes one file, `<package>/tail/hosted.ts`, whose default export is a
 * {@link HostedProgramFactory}; the generator lists it (`scripts/gen/registries.ts`), and the kernel's hosted entry starts
 * the one the word names. The kernel names no package.
 *
 * These are the bus engine's own shapes (`EngineMethod`, `RawHandler`, `StreamSource`) written as contract types, so a
 * package can build them without importing the engine: the engine takes a value of these types as it is, and the
 * compiler checks them where they meet.
 */
export interface HostedMethod {
  readonly effect: BusEffect;
  readonly fenced?: true;
  /** A method with no lane runs in `default`. */
  readonly lane?: string;
}

export type HostedHandler = (
  body: BusPayload,
  context: BusRequestContext,
) => Promise<BusResult<BusPayload | LedgeredAnswer<BusPayload>>>;

export interface HostedStreamItem {
  readonly version: StreamVersion;
  readonly body: BusPayload;
}

export type HostedStreamStart =
  | { readonly kind: 'resume'; readonly after: StreamVersion | null }
  | { readonly kind: 'reset'; readonly version: StreamVersion; readonly page: BusPayload; readonly more: boolean };

/** What the owner of a stream topic provides. Synchronous on purpose: it reads memory or one indexed query. */
export interface HostedStreamSource {
  start(from: StreamFrom, caller: string): HostedStreamStart;
  read(after: StreamVersion | null, max: number): readonly HostedStreamItem[];
  /** `wake` is called when something new may be readable. */
  watch(wake: () => void): Cancel;
}

/** What a program answers and serves on the bus. */
export interface HostedProgram {
  readonly methods: Readonly<Record<string, HostedMethod>>;
  readonly handlers: Readonly<Record<string, HostedHandler>>;
  /** Live: a program may add a topic while it runs. */
  readonly sources?: Readonly<Record<string, HostedStreamSource>>;
  /** Concurrency per lane. */
  readonly lanes?: Readonly<Record<string, number>>;
  /** Called once the bus is ready, after the process said hello. */
  start?(): void;
  /** Called when the bus ends (a drain, a close): stop work and save what waits. The exit code is the bus's, not this. */
  stop(): Promise<void>;
}

/** What the process knows when its program is built. */
export interface HostedProgramContext {
  readonly clock: Clock;
  /** A line for the operator's terminal (stderr); never the bus. */
  readonly say: (line: string) => void;
  /** Who the daemon launched this process as. */
  readonly identity: ProcessIdentity;
  /** Every plugin's `tail` half, from the generated registry. */
  readonly halves: readonly TailImplementation[];
  /**
   * Asks the daemon for one of the host methods this process was granted (`redaction.mask`, …). Resolves to `closed` while the
   * bus is not up and never rejects, like every bus call.
   */
  readonly host: BusPeer<HostApi>['call'];
  /** Announces an event of this process's own API to the daemon (a topic it declared); dropped while the bus is not up. */
  readonly announce: (topic: string, body: BusPayload) => void;
  /** The values the daemon put in this process's launch environment for the program (a folder, a list), by name. */
  readonly environment: Readonly<Record<string, string>>;
  /** `true` when this host runs on its own machine, linked to a daemon elsewhere (`fyd tails link`); absent when the daemon launched it. */
  readonly linked?: true;
  /**
   * Worker threads of this process, for a program that must keep a blocking call (a database read) off its own loop. Absent where
   * the host started none (a test): a program that needs one says so and refuses that part.
   */
  readonly workers?: WorkersPort;
  /**
   * Reading the owner's folders with the daemon's own fence, in this process. Absent where the daemon named no places (its
   * manifest allows it none, or this is no process of the daemon's): a program that needs it says so and refuses to start.
   */
  readonly reading?: HostedReading;
  /**
   * Only in a Tail host that runs on its own linked machine: what that machine offers, read fresh at each call. Absent in
   * the Tail host the daemon launched, which therefore serves no offer.
   */
  readonly offer?: () => Promise<LinkHostOffer>;
  /** With `offer`, only on a linked machine: what its owner allowed and asked to stop, read fresh at each call. */
  readonly consent?: LinkConsent;
  /** With `consent`, on a linked machine that can run ferrets. */
  readonly ferrets?: LinkedFerrets;
}

/** What a hosted process may read a person's folders with: the `imports` root, read-only, and the Git reads of a file list. */
export interface HostedReading {
  readonly roots: RootsPort;
  /** The owner's home folder, as the daemon knows it. */
  readonly home: () => string;
  /** Only in a folder held open through `roots`, and only the fixed questions; anything else throws. */
  readonly spawn: Pick<SpawnPort, 'run' | 'runBytes'>;
}

/**
 * Running ferrets on a linked machine, as its Tail host asks for it. Nothing that decides what runs comes in as a path, an
 * argument or an environment: the kernel reads consent again by the folder's name and builds the launch on this machine.
 */
export interface LinkedFerrets {
  readonly start: (asked: LinkedStart) => Promise<LinkedStarted>;
  readonly stop: LinkedPanes['stop'];
  readonly alive: LinkedPanes['alive'];
}

export interface LinkedStart {
  readonly ferret: string;
  readonly harness: string;
  readonly model?: string;
  readonly effort?: string;
  readonly mode: 'auto' | 'interactive';
  readonly conversation: { readonly kind: 'new' | 'resume'; readonly id: string };
  /** Into the home's memory file, never an argument. */
  readonly instructions: string;
  readonly prompt?: string;
  /** The allowed folder by name, and which folder that was when consent was read. */
  readonly folder: { readonly name: string; readonly identity: string };
}

export interface LinkConsent {
  /** The folder allowed by this name as it is now, or why nothing may start in it. */
  readonly folder: (name: string) => Promise<LinkAllowedFolder | { readonly refused: string }>;
  /** What to stop: everything once the machine believes it was revoked, else the folders `deny --stop` named. */
  readonly stops: () => Promise<{ readonly revoked: boolean; readonly folders: readonly string[] }>;
}

/**
 * What a plugin's `tail` half is given to build its service (`TailImplementation.service`): the process's way to the
 * daemon and nothing of any plugin's own (no halves, no registry).
 */
export type TailServiceContext = Pick<
  HostedProgramContext,
  'clock' | 'say' | 'identity' | 'host' | 'announce' | 'environment' | 'linked'
>;

/**
 * What a plugin's `tail` half serves on the Tail host's bus besides tails: methods and handlers named
 * `<plugin id>.`, started once the bus is ready and stopped when it ends. It is the program's own shape without streams or lanes (the kind's lanes are the host's own).
 */
export type TailService = Pick<HostedProgram, 'methods' | 'handlers' | 'start' | 'stop'>;

export interface HostedProgramFactory {
  /** The word after `fyd` this program answers to (`tails`). */
  readonly word: string;
  /** The plugin that owns this program: the id its process says in its hello. A program a host may run on its own (`fyd tails link`) names it. */
  readonly owner?: string;
  /** Builds the program, or says in one sentence why it cannot run here (the process then exits as not started). */
  build(context: HostedProgramContext): Promise<HostedProgram | { readonly refused: string }>;
}
