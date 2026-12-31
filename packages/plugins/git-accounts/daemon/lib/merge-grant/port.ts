/**
 * WHAT THE TOPIC GRANT AND THE MERGE CARD'S REVIEW LINE READ (D18, `topic-grant.ts`, `review-proof.ts`), each from the plugin that owns it. Nothing here is stored by Git accounts:
 * every fact is read at the moment it is used. A read that cannot be made rejects or answers `undefined`, and both are "no grant".
 */

/** A task as far as a merge grant looks at it. */
export interface GrantTask {
  readonly id: string;
  /** The pull requests the task links. */
  readonly prs: readonly string[];
  /** The id of the task's effective topic (its top task's), when it has one on this machine. */
  readonly topic: string | undefined;
  /** The ferrets that hold it: its owner and its assignee. */
  readonly holders: readonly string[];
  /** The task above it on this machine. */
  readonly parent: string | undefined;
}

export interface MergeGrantFacts {
  /**
   * The tasks that ship in this pull request (Board's merge gate), the OPEN ones whose links name it (a closed child rides the unit
   * for dependency order but ships nothing more, and is never asked for proof), and whether any task could not be read.
   */
  gate(
    pr: string,
  ): Promise<
    { readonly unit: readonly string[]; readonly linking: readonly string[]; readonly unreadable: boolean } | undefined
  >;
  task(id: string): Promise<GrantTask | undefined>;
  /** The owner's word on the topic (Asks). Only `own` grants anything. */
  autonomy(topic: string): Promise<'own' | 'ask' | undefined>;
  /** Whether Topics is on for the ferret that wants to merge. Off, or a switch that cannot be read: no topic grant (the stored word is not touched). */
  topicsOn(ferret: string): Promise<boolean>;
  /** Whether the judge passed the task on exactly this commit (Loops): the merge card shows it, no merge needs it. */
  judgePassed(task: string, head: string): Promise<boolean>;
  /** Loops is off, so nothing here passes a commit: the card then says nothing of a review. Absent: it is on. */
  loopsOff?(): boolean;
}
