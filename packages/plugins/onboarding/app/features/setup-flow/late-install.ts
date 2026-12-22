/**
 * WHAT THE CLOSING PAGE SAYS ABOUT A TOOL THAT WAS STILL INSTALLING WHEN THE PERSON WENT ON (pure: no React, no IO).
 *
 * The agents page lets a person go on while an install still runs (it stayed on one step for a while). Pages for that tool's sign-in
 * and permissions were passed or not drawn, and the bar never gains a page behind the person, so the closing page says where to go.
 * What the daemon still knows of the install decides the words; when it knows nothing, the sentence stays true at the moment they left.
 */
import type { ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';

/** The tool keys the agents page remembered as still installing (`stillInstalling`: keys joined by commas). */
export const stillInstallingKeys = (memory: Readonly<Record<string, unknown>>): readonly string[] =>
  typeof memory.stillInstalling === 'string' ? memory.stillInstalling.split(',').filter(key => key !== '') : [];

export function lateInstallLines(
  keys: readonly string[],
  progress: ToolInstallProgress | null,
  labelOf: (key: string) => string,
): readonly string[] {
  return keys.map(key => {
    const label = labelOf(key);
    const stage = progress?.items.find(item => item.harness === key)?.stage;
    return stage === 'done'
      ? `${label} was installed. Sign in to it in Settings › Logins.`
      : stage === 'failed'
        ? `${label} could not be installed. Try again in Settings.`
        : `${label} was still installing when you went on. Once it is ready, sign in to it in Settings › Logins.`;
  });
}
