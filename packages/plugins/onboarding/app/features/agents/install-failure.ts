/**
 * The one sentence under the install card when a tool did not end up usable. It says what the card says, once: a daemon reason that
 * already names the tool or already says "could not be installed" is a whole sentence and is never wrapped again, and a tool that WAS
 * installed but cannot be found is never called "not installed".
 */
import type { ToolInstallOutcome } from '@ferretry/plugin-runtimes/contract';

type Failed = Extract<ToolInstallOutcome, { readonly outcome: 'failed' }>;

const opensWith = (text: string, label: string): boolean => text.toLowerCase().startsWith(label.toLowerCase());

export function installFailureSentence(label: string, outcome: Failed, pinned: boolean): string {
  const reason = outcome.reason.trim();
  if (outcome.cause === 'not-found-after-install') {
    // Installed, so no "to do it yourself, run" clause: running the same install again is not the way out.
    return opensWith(reason, label) ? reason : `${label}: ${reason}`;
  }
  const whole = opensWith(reason, label) || /could not be installed/i.test(reason);
  const said = whole ? reason : `${label} could not be installed: ${reason}`;
  // A pinned plan's text describes Ferretry's own download (it names npm and is not runnable): no "run:" clause for it.
  return pinned ? said : `${said} To do it yourself, run: ${outcome.manualCommand}`;
}

/** An install that left tools not installed: the whole text (for a caller that shows one line) and each tool's own sentence (for its card). */
export class InstallFailure extends Error {
  override readonly name = 'InstallFailure';
  readonly byHarness: Readonly<Record<string, string>>;
  constructor(failed: readonly { readonly harness: string; readonly sentence: string }[]) {
    super(failed.map(one => one.sentence).join('\n'));
    this.byHarness = Object.fromEntries(failed.map(one => [one.harness, one.sentence]));
  }
}
