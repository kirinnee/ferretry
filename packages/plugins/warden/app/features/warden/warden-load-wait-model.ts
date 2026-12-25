import { type ViewerClock, viewerZoneName } from '@ferretry/app';
import { zonedWords } from '@ferretry/std';
import type { WardenStatusView } from '../../wire.ts';

/**
 * What the Warden page says while a busy computer holds the Warden's optional work, in the viewer's own zone. Two forms, each true of
 * what the daemon does at that moment:
 *  - only the processor is busy: prompts and moves go on and crashed ferrets are restarted, one at a time (the revive's CPU-only
 *    trickle); the closer looks at stuck ferrets wait;
 *  - memory or disk is under strain too: prompts and moves go on; restarts and the closer looks wait.
 * It never says "login renewals": the ordinary renewals of Logins go on, and the Warden's one extra try for a ferret whose login already
 * failed is not worth a sentence that would make a reader fear logins run out. The hour is left out, never guessed, when the daemon does
 * not know it. Nothing when nothing is held, nothing from an older daemon that sends no field, and nothing while the Warden is switched
 * off (it answers nothing then).
 */
export const wardenLoadWaitWords = (
  status: Pick<WardenStatusView, 'loadWait' | 'config'>,
  clock: ViewerClock = {},
): string | undefined => {
  const { loadWait: wait } = status;
  if (wait === undefined || status.config.enabled === false) return undefined;
  const since = wait.since === undefined ? Number.NaN : Date.parse(wait.since);
  const busy = Number.isFinite(since)
    ? `This computer has been very busy since ${zonedWords(since, viewerZoneName(clock))}.`
    : 'This computer is very busy.';
  return wait.cpuOnly === true
    ? `${busy} The Warden still answers prompts, moves ferrets and restarts crashed ones, one at a time. Closer looks at stuck ferrets wait.`
    : `${busy} The Warden still answers prompts and moves ferrets. Restarts and closer looks at stuck ferrets wait.`;
};
