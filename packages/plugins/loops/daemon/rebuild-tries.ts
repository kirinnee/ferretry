import { triesAdapter } from './adapters/rebuild/tries-adapter.ts';
import { buildRounds as buildRoundsOver } from './lib/rounds/wiring.ts';

/**
 * The round runner as the daemon runs it: `lib/rounds/wiring.ts` with the tries in git made by `adapters/rebuild/tries-adapter.ts`.
 * `lib/` never imports an adapter, so the adapter is handed in here, beside the entry, and a test hands in its own.
 */
export const buildRounds = (input: Omit<Parameters<typeof buildRoundsOver>[0], 'tries'>) =>
  buildRoundsOver({ ...input, tries: triesAdapter });
