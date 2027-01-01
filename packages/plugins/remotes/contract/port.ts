import { type Cancel, definePort } from '@ferretry/kernel/contract';
import type { ChannelKind } from './process-channel.ts';
import type { ByteLink } from './byte-link.ts';
import type { LaneName } from './lanes.ts';
import type { CommandsOffer, RemoteCapability, RemoteWorker } from './wire.ts';
import type { WorkerSaysOfItself, YesAsked, YesProof } from './yes.ts';

/** What this daemon knows of a named worker machine: its link is up, it was seen and is down, or it has never been seen. */
export type RemoteMachineState = 'online' | 'offline' | 'unknown';

/** How a remote process ended: its exit code (`null` when stopped by a signal) and one sentence a person can read. */
export interface RemoteEnd {
  /** The transport disappeared; this is NOT evidence that the far program exited. */
  readonly linkLost?: true;
  readonly code: number | null;
  readonly sentence: string;
}

/**
 * One process running on a worker machine, driven like a child this daemon started: text in, text out, an end. It never
 * throws and never rejects: a link that drops is an end, with the sentence that says whose machine it was.
 */
export interface RemoteProcess {
  /** What the process wrote, in order. Closes when it ends. */
  readonly output: ReadableStream<Uint8Array>;
  /** Sends text to the process. Text sent after the end is dropped. */
  write(text: string): void;
  /** Asks the far end to stop it. */
  close(): void;
  /** Settles once, when it has ended for any reason. */
  readonly ended: Promise<RemoteEnd>;
}

export type RemoteOpen =
  | { readonly ok: true; readonly process: RemoteProcess }
  | { readonly ok: false; readonly sentence: string };

export interface RemoteOpenOptions {
  /**
   * Reach only the worker whose DEVICE ID is `machine`, never one that merely calls itself that. A name is text a worker chose;
   * the id is the identity its session proved. For a launch that carries a secret.
   */
  readonly byId?: true;
  /**
   * Runs once the worker is chosen and before anything is sent to it, with its device id. A throw refuses the open and sends
   * nothing (the audit record of a secret sent is written here, so no secret goes unrecorded).
   */
  readonly before?: (worker: string) => Promise<void>;
  /** Synchronous final admission check after auditing, immediately before sending launch bytes. */
  readonly valid?: () => boolean;
  /** Tracks the process before open bytes leave, so a policy change can stop even an unanswered launch. */
  readonly started?: (process: RemoteProcess) => void;
}

/** A command for a worker: the words as they were given, never a line for a shell. */
export interface RemoteCommandSpec {
  readonly argv: readonly string[];
  /** The folder it starts in; the home folder of the worker's user when absent. */
  readonly dir?: string;
  /** Names this one run for ever; a worker never runs one id twice. */
  readonly id: string;
  /** The ferret whose grant it runs under. The worker holds that grant and refuses a command without one. */
  readonly ferret: string;
}

/**
 * How a command ended. `refused`: NOTHING RAN. `lost`: the link went while it was on its way or running, so what it did is not
 * known; it is never sent again. Neither is ever told as the other.
 */
export type RemoteCommandEnd =
  | {
      readonly kind: 'ended';
      /** `null`: a signal ended it. */
      readonly code: number | null;
      readonly signal?: string;
      /** Bytes of output past the bound, which were not sent. */
      readonly dropped: number;
      /** What it started still runs: `ours` ends with the grant, `theirs` belongs to another user there and cannot be ended. */
      readonly left?: 'ours' | 'theirs';
    }
  | { readonly kind: 'refused'; readonly sentence: string }
  | { readonly kind: 'lost'; readonly started: boolean; readonly sentence: string };

/** A live terminal on a worker. The worker decides which shell it is. */
export interface RemoteTerminalSpec extends Omit<RemoteCommandSpec, 'argv'> {
  readonly cols: number;
  readonly rows: number;
}

export interface RemoteCommandEvents {
  readonly started?: () => void;
  readonly output: (fd: 1 | 2, bytes: Uint8Array) => void;
}

export interface RemoteCommand {
  /** Asks the worker to end it and everything it started. The end still comes through `ended`. */
  stop(): void;
  /** Settles once. Never rejects. */
  readonly ended: Promise<RemoteCommandEnd>;
}

/** `ended` as a command's. What is typed after the end goes nowhere. */
export interface RemoteTerminal extends RemoteCommand {
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
}

/** A linked worker that was started to take commands. */
export interface CommandWorker extends CommandsOffer {
  /** The device id its session proved. */
  readonly id: string;
  /** What it calls itself. */
  readonly name: string;
  /** Whether its link came through the relay. Commands go over no other. */
  readonly relay: boolean;
}

/** What the worker said to a press of the owner's. `lost`: no answer came, so it is not known. */
export type WorkerSaid<T> =
  | ({ readonly kind: 'ok' } & T)
  /** The worker itself said no. */
  | { readonly kind: 'denied'; readonly sentence: string }
  /** It was not asked: it is not connected, or by no link that takes commands. */
  | { readonly kind: 'away'; readonly sentence: string }
  | { readonly kind: 'lost'; readonly sentence: string };

/** A yes as the page made it; the worker counts the signed words itself and takes nothing here on trust. */
export interface RemoteYes extends YesAsked {
  readonly press: string;
  readonly proof: YesProof;
}

/**
 * The commands lane of every link that offered one. The worker holds the grants; which ferret asks is this side's word, and
 * `allowed` is the caller's last one, asked with no await between the answer and the write.
 */
export interface RemoteCommandsApi {
  workers(): readonly CommandWorker[];
  /** Workers that took commands until their link ended a moment ago, and that link again by themselves while they run. */
  comingBack(): readonly Pick<CommandWorker, 'id' | 'name'>[];
  /** By DEVICE ID only, never by a name. */
  run(worker: string, spec: RemoteCommandSpec, events: RemoteCommandEvents, allowed: () => boolean): RemoteCommand;
  /** The same for a live terminal, on a worker whose `can` says so. */
  terminal(
    worker: string,
    spec: RemoteTerminalSpec,
    events: RemoteCommandEvents,
    allowed: () => boolean,
  ): RemoteTerminal;
  /** Whose grants still run on this worker: asked at every new link, and the worker ends every other one. */
  grantsOn(answer: (worker: string) => readonly string[]): Cancel;
  /** A number of the worker's for one press of the owner's, with what it says of itself. */
  number(worker: string, press: string): Promise<WorkerSaid<Omit<WorkerSaysOfItself, 'worker'>>>;
  yes(worker: string, yes: RemoteYes): Promise<WorkerSaid<{ readonly leftMs: number }>>;
  reaches(
    worker: string,
    change: { readonly press: string; readonly next: string; readonly proof: YesProof },
  ): Promise<WorkerSaid<object>>;
  /** Ends a ferret's grant there and everything under it. `false`: the worker is away and was not told. */
  over(worker: string, ferret: string): boolean;
  /** Told when a worker ended a grant by itself. */
  onOver(listener: (worker: string, ferret: string) => void): Cancel;
}

/** A browser for one yes. The worker decides everything else about it: the folder, the program, how it is protected. */
export interface RemotePageSpec {
  /** Names this one browser for ever; a worker never opens one id twice. */
  readonly id: string;
  /** The ferret whose yes it runs under. The worker holds that yes and refuses without one that covers pages. */
  readonly ferret: string;
  readonly view: { readonly width: number; readonly height: number };
  /** Put before every page's name. */
  readonly prefix: string;
}

/** The pages lane of every link whose worker said `page`. A browser there speaks the lines of the browser program. */
export interface RemotePagesApi {
  /** By DEVICE ID only. Answers once a page there has answered, or with the sentence why not. `allowed` is the caller's last word before the write. */
  open(worker: string, spec: RemotePageSpec, allowed: () => boolean): Promise<RemoteOpen>;
}

/** One worker whose link is up, with the way to talk to it. The id is the device id the session proved. */
export interface LinkedWorker extends RemoteWorker {
  /**
   * One lane of this worker's link: a byte stream of its own that nothing else on the link can read or write (contract/lanes.ts).
   * A plugin takes the lane for what it runs and frames it as it likes.
   */
  lane(name: LaneName): ByteLink;
  /** Ends the link now, with the close that says its channel carried a frame nobody can read. */
  endBadChannel(): void;
}

/**
 * What Remotes lends another plugin that runs something over a worker's link. TWO WAYS IN, one link:
 *
 * - A LANE, for a plugin with a wire of its own (a phone's screen: pictures, touches, a text tree): who is linked, and a byte
 *   stream per link. A listener is told of every worker as it links, BEFORE the worker's first bytes are read, so it sees them
 *   all; end a lane's use by `lane(…).onClose`.
 * - A PROCESS, for a plugin that runs a program on the worker and drives it as text in and out (a remote browser): Remotes
 *   owns the channel numbering, the open/refused handshake, the caps and the end of each process.
 *
 * A machine is named by what the worker CALLS itself (display text it chose, not an identity): two live links with one name are
 * refused, never guessed between. A launch never falls back to this machine when the worker is not there.
 */
export interface RemotesApi {
  linked(): readonly LinkedWorker[];
  onLinked(listener: (worker: LinkedWorker) => void): Cancel;
  /** The capabilities a worker said it offers, when it is linked. */
  offers(id: string): readonly RemoteCapability[] | undefined;
  /** A machine is a worker's name or its device id. */
  state(machine: string): RemoteMachineState;
  /** Starts one process of `kind` on the machine. `launch` is the one text that kind's worker program reads. */
  open(machine: string, kind: ChannelKind, launch: string, options?: RemoteOpenOptions): Promise<RemoteOpen>;
  /** Commands on a worker. Lent to the plugin that holds the grants and absent for every other one. */
  readonly commands?: RemoteCommandsApi;
  /** Pages on a worker, under the same grants. Lent with {@link commands} and to nobody else. */
  readonly pages?: RemotePagesApi;
}

export const RemotesPort = definePort<RemotesApi>('remotes');
