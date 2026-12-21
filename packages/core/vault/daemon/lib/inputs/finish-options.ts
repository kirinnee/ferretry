import type { LoginEntryId, SignInId, TwoFactorId } from './borrowed.ts';

/** Details carried to every ending of an input request. */
export interface FinishOptions {
  closeCard: boolean;
  tellAgent: boolean;
  /** A held restoration after a copy ended; said in every ending. */
  restoration?: string;
  submitted?: boolean;
  uncertain?: boolean;
  /** The saved login the value was typed from. */
  entry?: LoginEntryId;
  /** Whether "Save as" kept the typed value. */
  saved?: boolean;
  /** The value was a secure copy, pasted. */
  sealed?: boolean;
  /** It ended because the target kept changing under the card, not because it became another target. */
  unsettled?: boolean;
  /** The 2FA key a code the daemon made and typed came from. */
  factor?: TwoFactorId;
  /** The sign-in a task-plan line filled. */
  signIn?: SignInId;
}
