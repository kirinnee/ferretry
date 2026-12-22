import type { SessionId } from '../../session-id.ts';

/**
 * Where an agent reads its assignment. Turn one is a file the agent is told to open rather than a
 * payload typed into a TUI, so a task of any size survives paste handling.
 */
export interface SessionTaskStore {
  /** Persists the turn-one document and returns the absolute file the agent must read. */
  writeAssignedTask(id: SessionId, document: string): Promise<string>;
}

/**
 * The environment one session's pane is launched with, and the ONLY place a per-session plaintext
 * secret is kept.
 *
 * It is deliberately not part of `SessionLifecycleConfig`. The config is merged into the session
 * DOCUMENT, which the session list, the task-board enrichment and analytics all read back and the
 * API projects — so a capability stored there would be handed to every caller holding the admin
 * token, and the whole point of a per-session credential is that only that session holds it.
 *
 * `read` answers the empty environment for a session that has none, because a launch must never fail
 * on the absence of a secret it was not given.
 */
export interface SessionEnvironmentStore {
  write(id: SessionId, environment: Readonly<Record<string, string>>): Promise<void>;
  read(id: SessionId): Promise<Readonly<Record<string, string>>>;
}

/**
 * Persists the hash of a session's newly issued credential into its configuration document.
 *
 * Its own port rather than a repository write, because a revive replaces a pane without holding a
 * lifecycle record, and the hash must still have exactly one place it is written to.
 */
export interface SessionCapabilityHashStore {
  record(id: SessionId, hash: string): Promise<void>;
  /** Drops the stored hash, so no presented credential names this session until a launch records a new one. */
  erase(id: SessionId): Promise<void>;
  /**
   * A PERSON CUT THIS SESSION OFF (`fy session revoke-credential`): drops the hash AND marks the session
   * `credentialRevoked`, in one write, so no launch rotates it a credential again until a person resumes it.
   */
  cutOff?(id: SessionId): Promise<void>;
  /** Whether the session carries that mark. */
  isCutOff?(id: SessionId): Promise<boolean>;
  /** Clears the mark: a person resumed the session, so its next launch is handed a credential again. */
  restore?(id: SessionId): Promise<void>;
}
