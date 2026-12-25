import { type ViewerClock, viewerZoneName } from '@ferretry/app';
import { zonedWords } from '@ferretry/std';
import type { WardenLoadWait } from '../../wire.ts';

/**
 * What the Warden page says while a busy computer holds the Warden's optional work: THAT it waits, for WHAT, and SINCE WHEN (in the
 * viewer's own zone, with its name). The hour is left out, never guessed, when the daemon does not know it. Nothing when nothing is
 * held, and nothing from an older daemon that sends no field. The sentence is true only while the held acts are exactly these: the
 * closer looks (loop and stuck-ferret investigations, the fix ladder), login renewals and automatic restarts wait; answering prompts and
 * moving a ferret to another login go on.
 */
export const wardenLoadWaitWords = (wait: WardenLoadWait | undefined, clock: ViewerClock = {}): string | undefined => {
  if (wait === undefined) return undefined;
  const since =
    wait.since === undefined || !Number.isFinite(Date.parse(wait.since))
      ? ''
      : ` since ${zonedWords(Date.parse(wait.since), viewerZoneName(clock))}`;
  return `Waiting${since}: this computer is very busy. The Warden still answers prompts and moves ferrets to another login; closer looks, login renewals and automatic restarts come when it calms down.`;
};
