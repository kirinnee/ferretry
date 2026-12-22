/**
 * The owner-facing notice the warden keeps ONE of per cause (today's machine agenda): "these cards have no ferret",
 * "these ferrets are stuck on an unsent message". The lists in this directory only know this port; `build` binds it to
 * Asks (a notice per cause, replaced when its members change, closed when the cause clears).
 */

/** What a list asks the notice to say. Plain text only: Asks carries no card rows, so a list names its members. */
export interface MachineRaise {
  readonly title?: string;
  readonly subject: string;
  readonly why: string;
  readonly premise?: string;
  readonly context?: string;
  readonly howToResolve: string;
  readonly waitingSince?: string;
  readonly notice?: true;
  /** The owner has something to DO (free the disk): an ask waiting on them (a task), so it counts as a need, not an update. */
  readonly needsOwner?: true;
  readonly ping?: true;
  readonly offerClose?: true;
  readonly cards?: readonly { readonly task: { readonly id: string }; readonly title?: string }[];
  readonly [key: string]: unknown;
}

/** The members each cause listed the last time it was raised, so a new one can be told from one the owner saw. */
export interface MachineMembersStore {
  read(): Promise<Readonly<Record<string, readonly string[]>>>;
  write(members: Readonly<Record<string, readonly string[]>>): Promise<void>;
}

/** What each notice listed the last time it was raised, kept across a restart: a closed notice stays closed for those members. */
export interface ListedNoticesStore {
  read(ref: string): Promise<ReadonlySet<string>>;
  write(ref: string, members: readonly string[]): Promise<void>;
  forget(ref: string): Promise<void>;
}

/** What the notices under one ref stand at (`MachineAgendaPort.standing`). */
export interface NoticeStanding {
  readonly raised: boolean;
  readonly open: boolean;
  /** When the latest closed one was closed; absent while open, never raised, or when a closed one has no readable close time. */
  readonly closedAtMs?: number;
}

/** A notice raised once per EPISODE (a day, say), whose episodes are read back: what a cooldown that only Asks may decide needs. */
export interface MachineEpisodePort {
  /**
   * Raises the notice of ONE episode (`episode` is part of its key) at most once, EVER: Asks answers a second raise of the same
   * episode with the ask it already holds, open or closed, and never opens it again. A notice the owner dismissed therefore cannot be
   * reopened inside its episode by anyone, in whatever order the reads and the dismissal landed.
   */
  raiseOnce(ref: string, request: MachineRaise, episode: string): Promise<unknown>;
  /**
   * Where the notices under `ref` (one per episode) stand NOW: `raised: false` when none was ever raised; else `open` when any is
   * open, else when the latest was closed (`closedAtMs`; absent when no close time can be read from a closed one). THROWS when it
   * cannot be read.
   */
  standing(ref: string): Promise<NoticeStanding>;
}

/** Closes every notice of every episode raised under a ref (`MachineEpisodePort.raiseOnce`): idempotent, a no-op when none is open. */
export interface MachineEpisodeCloser {
  resolveEpisodes(ref: string, note?: string): Promise<unknown>;
}

/** Raise or refresh the notice for one cause; close it when the cause clears. */
/** The ONE notice for a key, for life: a second raise of the same key (a retry, a restart) says nothing more. */
export interface MachineKeyedPort {
  raiseOnce(ref: string, request: MachineRaise): Promise<unknown>;
}

export interface MachineAgendaPort {
  raiseOrUpdate(ref: string, request: MachineRaise, members?: readonly string[]): Promise<unknown>;
  resolve(ref: string, note?: string): Promise<unknown>;
}
