import type { SurfaceOpener, TerminalSize } from '../../../contract/index.ts';
import type { TerminalHolderStanding } from './standing.ts';
import type { TerminalCapture } from './redraw.ts';

export interface TerminalRecord extends TerminalSize {
  readonly id: string;
  readonly ownerId: string;
  readonly title: string;
  readonly root: string;
  readonly tmuxSession: string;
  readonly createdAtMs: number;
  readonly lastActivityAtMs: number;
  /**
   * Who opened this shell. ABSENT MEANS UNRECORDED — a pane created before the
   * daemon recorded provenance, or one whose stored opener this build cannot
   * read — and it travels to the wire as an absent field rather than a default.
   */
  readonly openedBy?: SurfaceOpener;
  /** The terminal's human name, when it was opened with one. Unique within its session. */
  readonly name?: string;
  /** The computer this terminal really stands on, when it is not this one (see {@link BridgePane}). */
  readonly on?: string;
  /**
   * tmux's pane id (`%12`): what an act on this terminal is keyed by (`targetRef('terminal', paneId)`), because it
   * is what the Vault sees in a card's facts (`paneProof.paneId`). Absent where tmux did not say.
   */
  readonly paneId?: string;
  /** The name of the program in the pane's foreground, as listed (the shell itself when nothing runs); absent where tmux did not say. */
  readonly foreground?: string;
}

/**
 * A terminal that stands on ANOTHER computer. Its pane here holds one verb of Ferretry's own `fy`, which carries what is typed and printed, and
 * never a shell of this computer. Only a plugin asks for one, through `TerminalsApi.bridge`: no route and no tool can.
 */
export interface BridgePane {
  /** The program in place of the shell, by its full path, and its words. */
  readonly argv: readonly string[];
  /** All this pane's environment gets from here: none of the owner's terminal settings, and no marked secret. */
  readonly environment: Readonly<Record<string, string>>;
  /** The name of that computer, as this daemon knows it. */
  readonly on: string;
}

export interface TerminalSession {
  readonly id: string;
  readonly cwd: string;
}

export interface TerminalSessionResolver {
  resolve(sessionReference: string): Promise<TerminalSession | undefined>;
}

/** Where one terminal owner stands: finished and gone owners' terminals are the ones that may be reclaimed. */
export interface TerminalOwnerStanding {
  readonly standing: TerminalHolderStanding;
  /** The session's status word, or `removed`. */
  readonly status: string;
  /** What a person calls the owner: its callsign, else its name, else its id. */
  readonly label: string;
}

export interface TerminalOwnerDirectory {
  standing(ownerId: string): Promise<TerminalOwnerStanding>;
}

/** What asked for finished terminals to be closed: the daemon starting, its periodic sweep, or the owner. */
export type TerminalCloseTrigger = 'boot' | 'sweep' | 'owner';

export interface TerminalRuntimePort {
  list(): Promise<readonly TerminalRecord[]>;
  /** Canonical CURRENT cwd of every live pane. Any unreadable endpoint or cwd throws. */
  roots(): Promise<readonly string[]>;
  create(input: {
    readonly ownerId: string;
    readonly id: string;
    readonly title: string;
    readonly cwd: string;
    readonly size: TerminalSize;
    /** Omitted when nothing about the caller could be attested. */
    readonly openedBy?: SurfaceOpener;
    readonly name?: string;
    readonly bridge?: BridgePane;
  }): Promise<TerminalRecord>;
  rename(record: TerminalRecord, title: string): Promise<void>;
  resize(record: TerminalRecord, size: TerminalSize): Promise<void>;
  write(record: TerminalRecord, bytes: Uint8Array): Promise<void>;
  /**
   * The pane's newest `historyLines` of history and its screen, with their colours, and its cursor and
   * size, in ONE consistent read.
   */
  capture(record: TerminalRecord, historyLines: number): Promise<TerminalCapture>;
  /** The last `lines` lines as plain text. */
  text(record: TerminalRecord, lines: number): Promise<string>;
  /** The foreground program's name. */
  foreground(record: TerminalRecord): Promise<string>;
  kill(record: TerminalRecord): Promise<void>;
}

export interface TerminalClock {
  now(): number;
}

export interface TerminalIdSource {
  next(): string;
}
