/**
 * Every comment the cutter writes. The last line of each is the ONE command the reader should run, so an agent
 * that does not know the train still knows what to do next (doctrine: "every refusal names the next step").
 */
import { landSubject } from './manifest.ts';
import type { Member } from './types.ts';

const next = (command: string): string => `\n\nNext: \`${command}\``;

export const statusCommand = (pr?: number): string =>
  `bun scripts/train/train.ts status${pr === undefined ? '' : ` --pr ${pr}`}`;
export const rebaseCommand = (base: string): string =>
  `git fetch origin && git rebase origin/${base} && git push --force-with-lease`;
export const proveCommand = (pr: number): string => `task ci:prove && git push && task pr:ready ${pr}`;
export const readyCommand = (pr: number): string => `task pr:ready ${pr}`;
export const landCommand = (): string => 'bun scripts/train/train.ts land';

export function joined(n: number, url: string, pr: number): string {
  return `In train ${n}: ${url}. Nothing to do; the train lands it when its run is green.${next(statusCommand(pr))}`;
}

export function conflict(pr: number, files: readonly string[], withPrs: readonly number[], base: string): string {
  const where = withPrs.length === 0 ? base : `${base} + ${withPrs.map(n => `#${n}`).join(' ')}`;
  return `#${pr} left out of the train: it conflicts with ${where} in ${files.slice(0, 8).join(', ')}${files.length > 8 ? ', …' : ''}. It keeps \`ready\`; the rebase push drops it, so re-add it after.${next(rebaseCommand(base))}`;
}

export function waitingOnDependency(pr: number, on: readonly number[]): string {
  return `#${pr} waits for ${on.map(n => `#${n}`).join(' ')} to merge or join the same train; it never rides without ${on.length === 1 ? 'it' : 'them'}.${next(statusCommand(pr))}`;
}

export function retargeted(pr: number, parent: number, base: string): string {
  return `Retargeted to \`${base}\` and recorded \`Depends-On: #${parent}\` in the body. Ready CI reruns on the new base; this PR joins a train only after that run is green, and only with #${parent}.${next(statusCommand(pr))}`;
}

export function ejected(
  pr: number,
  n: number,
  files: readonly string[],
  runUrl: string | undefined,
  why: string,
): string {
  const list = files.length === 0 ? 'no single file' : files.slice(0, 8).join(', ');
  return `Ejected from train ${n}: ${why}. Failing: ${list}.${runUrl === undefined ? '' : ` Run: ${runUrl}.`} The train was rebuilt without this PR (nothing was reverted); \`ready\` was removed and \`train-ejected\` added. Fix those files on this branch, then re-add \`ready\`; it rejoins the queue oldest first.${next(proveCommand(pr))}`;
}

export function leftTrain(pr: number, n: number, why: string): string {
  return `Left train ${n}: ${why}. It rejoins when \`ready\` is set again with Ready CI green.${next(readyCommand(pr))}`;
}

export function fixRequested(pr: number, n: number, files: readonly string[], until: string): string {
  return `Train ${n} is red because of this PR (${files.slice(0, 8).join(', ')}). One fix round: push a fix to this branch and re-add \`ready\` by ${until}, or it is ejected.${next(proveCommand(pr))}`;
}

export function aborted(
  n: number,
  why: string,
  thrownAwayVcpuMinutes: number | undefined,
  members: readonly Member[],
): string {
  const cost =
    thrownAwayVcpuMinutes === undefined
      ? ''
      : ` The aborted run threw away about ${Math.round(thrownAwayVcpuMinutes)} vCPU-minutes of CI.`;
  return `Train ${n} aborted: ${why}.${cost} Members keep \`ready\` (${members.map(m => `#${m.pr}`).join(' ')}); the next tick cuts them again.${next(statusCommand())}`;
}

export function notMerged(pr: number, n: number, minutes: number): string {
  return `Train ${n} merged ${minutes} min ago but this PR does not read MERGED yet. A lead has been told.${next(statusCommand(pr))}`;
}

export function greenMessage(n: number, url: string, members: readonly Member[]): string {
  return `train ${n} is green (${members.map(m => `#${m.pr}`).join(' ')}): ${url} . Merge it: ${landCommand()} (merge commit "${landSubject(n, members)}")`;
}
