/**
 * WHAT THE CLOSING PAGE SAYS ABOUT A TOOL THAT WAS STILL INSTALLING WHEN THE PERSON WENT ON (pure: no React, no IO).
 *
 * The agents page lets a person go on while an install still runs (it stayed on one step for a while). Pages for that tool's sign-in
 * and permissions were passed or not drawn, and the bar never gains a page behind the person, so the closing page says where to go.
 * What the daemon still knows of the install decides the words; when it knows nothing, the sentence stays true at the moment they left.
 */
import type { ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';

const keysIn = (memory: Readonly<Record<string, unknown>>, name: string): readonly string[] => {
  const value = memory[name];
  return typeof value === 'string' ? value.split(',').filter(key => key !== '') : [];
};
/** The tool keys the agents page remembered as still installing (`stillInstalling`: keys joined by commas). */
export const stillInstallingKeys = (memory: Readonly<Record<string, unknown>>): readonly string[] =>
  keysIn(memory, 'stillInstalling');
/** The tools ticked and neither here nor running when the person went on while another install ran. */
export const notInstalledKeys = (memory: Readonly<Record<string, unknown>>): readonly string[] =>
  keysIn(memory, 'notInstalled');

/** A tool the person ticked that was never installed, because another install was running when they went on. */
const notInstalledLines = (keys: readonly string[], labelOf: (key: string) => string): readonly string[] =>
  keys.map(
    key =>
      `${labelOf(key)} was not installed, because another install was running. Go back to the AI tools page to install it.`,
  );

/**
 * The one closing text about tools that were not set up when the person went on, or nothing. The "still installing" sentence is for a tool
 * whose sign-in was NOT answered in this run (a person who signed in has been told); "not installed" is always true of what was ticked and
 * left out. Nothing remembered says nothing, so an old text never outlives what it was about.
 */
export function closingInstallWords(input: {
  readonly still: readonly string[];
  readonly notInstalled: readonly string[];
  readonly signedInHere: boolean;
  readonly progress: ToolInstallProgress | null;
  /** The tools the machine's list says are here (read when the setup opened). */
  readonly here: ReadonlySet<string>;
  readonly labelOf: (key: string) => string;
}): string | undefined {
  const lines = [
    ...(input.signedInHere ? [] : lateInstallLines(input.still, input.progress, input.labelOf, input.here)),
    ...notInstalledLines(
      input.notInstalled.filter(key => !input.here.has(key)),
      input.labelOf,
    ),
  ];
  return lines.length === 0 ? undefined : lines.join(' ');
}

export function lateInstallLines(
  keys: readonly string[],
  progress: ToolInstallProgress | null,
  labelOf: (key: string) => string,
  here: ReadonlySet<string> = new Set(),
): readonly string[] {
  return keys.map(key => {
    const label = labelOf(key);
    const stage = progress?.items.find(item => item.harness === key)?.stage;
    // A tool that has landed since (the list says it is here) and that the daemon no longer describes was installed, whatever the daemon forgot.
    return stage === 'done' || (stage === undefined && here.has(key))
      ? `${label} was installed. Sign in to it in Settings › Logins.`
      : stage === 'failed'
        ? `${label} could not be installed. Go back to the AI tools page to try again.`
        : `${label} was still installing when you went on. Once it is ready, sign in to it in Settings › Logins.`;
  });
}
