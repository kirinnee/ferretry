import type { HarnessScreenReader, HarnessScreenReading } from '@ferretry/core-ferrets/contract';

/**
 * No agy screen has been captured (the CLI needs the owner's sign-in to reach its composer), so every frame is unreadable:
 * Ferrets then sends no automatic keys and decides nothing from the pane. A fixture-backed reader replaces this once a
 * real capture exists (README: Known gaps).
 */
const UNKNOWN: HarnessScreenReading = { working: true, atPrompt: false, composer: null };

export const antigravityScreen: HarnessScreenReader = { key: 'antigravity', read: () => UNKNOWN };
