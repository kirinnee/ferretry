import type { ModeDeps, ModeDriver } from '../../../contract/index.ts';

/** The OpenCode port: per-family prompts, reminders, prune, auto-compaction. Built by the strict-session PR (E). */
export function strictMode(_deps: ModeDeps): ModeDriver {
  throw new Error('not built yet');
}
