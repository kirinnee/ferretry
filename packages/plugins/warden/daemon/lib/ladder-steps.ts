/**
 * WHERE EACH FERRET STANDS ON THE STUCK LADDER, as the status route says it (Surfaces S4). Read only: it changes nothing and
 * reads nothing the ladder does not already hold.
 *
 *   interrupted   the durable episode says Escape was CONFIRMED pressed (`state.recoveryEpisodes`, phase `pressed`)
 *   nudged        the monitor holds a nudge that was DELIVERED to this launch and no life sign has ended it
 *   checking      the model step is unsure and the quiet is still being counted (`judgedUnsure`, nothing nudged yet)
 *
 *   login_*       the stray-login catcher found a failed login it could not put right (`stray-logins.ts`)
 *
 * A step is said only on evidence: a nudge that was refused, failed or only queued is not "nudged", and a ferret the monitor
 * does not look at has no step. The highest step wins. Pure apart from the `look` it is handed.
 */

import type { WardenLadderStep } from '../../contract/wire.ts';
import type { WardenRuntimeState } from './state.ts';
import type { StrayWhy } from './stray-logins.ts';

/** What the liveness monitor can tell of one ferret's episode, before the ladder's own durable record. */
export interface LadderLook {
  readonly step: 'checking' | 'nudged' | StrayWhy;
  readonly since?: string;
}

export function ladderRows(
  state: WardenRuntimeState,
  ids: readonly string[],
  look: (id: string) => LadderLook | undefined,
  mayRead: (id: string) => boolean,
): WardenLadderStep[] {
  const rows = new Map<string, WardenLadderStep>();
  for (const [ferret, episode] of Object.entries(state.recoveryEpisodes ?? {}))
    if (episode.phase === 'pressed' && mayRead(ferret))
      rows.set(ferret, {
        ferret,
        step: 'interrupted',
        ...(episode.pressedAt === undefined ? {} : { since: episode.pressedAt }),
      });
  for (const ferret of ids) {
    if (!mayRead(ferret)) continue;
    const seen = look(ferret);
    if (seen !== undefined && (!rows.has(ferret) || seen.step.startsWith('login_')))
      rows.set(ferret, { ferret, step: seen.step, ...(seen.since === undefined ? {} : { since: seen.since }) });
  }
  return [...rows.values()];
}
