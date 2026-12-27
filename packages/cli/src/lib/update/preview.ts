/**
 * `fy update` ON A PREVIEW BUILD (docs/updating.md, "The rolling preview build"). Every preview is version 5.0.0 and unsigned, so the
 * updater of releases has nothing to compare and nothing to verify; this is the other way, and a release build never takes it.
 *
 * THE WORK IS A SCRIPT'S (`scripts/release/update.sh`, `nix-update.sh`), compiled into this program: it stops the daemon, copies the
 * Ferretry folder, puts the new programs in and starts the daemon again, and its last line says what is true. Here is only which
 * script, the question before it, and the report the app reads after it.
 */
import { instantFromEpochMs, nixLine } from '@ferretry/std';
import { EXIT } from '../errors.ts';
import {
  type InstallFacts,
  type InstallMethod,
  type PreviewBuild,
  type PreviewWay,
  previewWay,
  serializeUpdateReport,
} from './ports.ts';
import { nixPreview } from './preview-nix.ts';
import { isYes } from './profile-switch.ts';
import type { DaemonUpdateOptions } from './updater.ts';

/** What to run: one of the scripts in this program, with the folder of the `fy` it is for first on its `PATH`. */
export interface PreviewJob {
  readonly script: 'update.sh' | 'nix-update.sh' | 'old-copies.sh';
  readonly args: readonly string[];
  readonly bin: string;
  /** Said to the script beside the cleaned environment. */
  readonly variables: Readonly<Record<string, string>>;
}

interface Folders {
  readonly count: number;
  readonly kilobytes: number;
}
/** The copies of the data beside the folder; `unmarked` are the ones an older version made, which no clean-up ever deletes. */
export interface Copies extends Folders {
  readonly unmarked?: Folders;
}

export interface PreviewUpdateDeps {
  /** This program's own build. */
  readonly own: { readonly stamp: number; readonly version: string };
  readonly clientName: string;
  /** The line for a computer the scripts are not for. */
  readonly macLine: string;
  newest(): Promise<PreviewBuild | undefined>;
  /** Runs the script to its end, each line of its output to `say` as it comes, and answers its exit code. */
  run(job: PreviewJob, say: (line: string) => void): Promise<number>;
  /** How many copies of the data stand beside the folder, and how big they are. */
  copies(): Promise<Copies>;
  /**
   * Whether the owner lets an update delete old copies, and the daemon that runs now has run long enough to be a good one. Asked of that
   * daemon, which knows the setting in effect: the file can hold an edit that still waits for the owner.
   */
  mayRemoveOldCopies(): Promise<boolean>;
  writeReport(path: string, body: string): Promise<void>;
  ask(question: string): Promise<string>;
  readonly interactive: boolean;
  out(line: string): void;
  err(line: string): void;
  nowMs(): number;
}

/** The preview's way on this computer, or `undefined`: the updater of releases goes on as it always did. */
export function previewWayFor(
  options: DaemonUpdateOptions,
  facts: InstallFacts,
  method: InstallMethod,
  previewBuild: boolean,
): PreviewWay | undefined {
  // A named version is a release, and moving a `nix shell` into the profile is not an update.
  if (options.to !== undefined || options.major === true || options.switchToProfile === true) return undefined;
  return previewWay(facts, method, previewBuild);
}

const jobFor = (way: Exclude<PreviewWay, { kind: 'line' }>, stamp: number): PreviewJob =>
  way.kind === 'nix'
    ? nixPreview(way, stamp)
    : { script: 'update.sh', args: [], bin: way.bin, variables: { FY_UPDATE_STAMP: String(stamp) } };

const byHand = (on: Extract<PreviewWay, { kind: 'line' }>['on'], deps: PreviewUpdateDeps): string => {
  switch (on) {
    case 'mac':
      return `On a Mac, update with this line. It makes no copy of your data first:\n${deps.macLine}`;
    case 'mac-nix':
      return `On a Mac with Nix: stop the daemon with ${deps.clientName} daemon stop, copy the folder ~/.ferretry to a new name next to it, update the Ferretry entry of your nix profile (find its name with ${nixLine('profile list')}, then run ${nixLine('profile upgrade --refresh <name>')}), then run ${deps.clientName} daemon restart.`;
    case 'other':
      return 'Update this Ferretry the way it was installed.';
  }
};

const size = (kilobytes: number): string =>
  kilobytes >= 1024 * 1024
    ? `${(kilobytes / 1024 / 1024).toFixed(1)} GB`
    : `${String(Math.max(1, Math.round(kilobytes / 1024)))} MB`;

/** Said by the script instead of "It deletes nothing", and by the last line, when the owner turned the clean-up on. */
const OLD_COPIES_GO = 'Old copies are deleted after an update: the newest 3 stay, and one at least a day old.';

/** " 2 copies, 2.4 GB together, are from an older version: they stay until you delete them." */
const unmarkedWords = (unmarked: Folders | undefined): string =>
  unmarked === undefined || unmarked.count === 0
    ? ''
    : unmarked.count === 1
      ? ` 1 copy, ${size(unmarked.kilobytes)}, is from an older version: it stays until you delete it.`
      : ` ${String(unmarked.count)} copies, ${size(unmarked.kilobytes)} together, are from an older version: they stay until you delete them.`;

/** "There are 3 copies of your data now, 4.1 GB together. Nothing deletes them." */
export const copiesSentence = (copies: Copies, go = false): string | undefined =>
  copies.count === 0
    ? undefined
    : `${copies.count === 1 ? 'There is 1 copy' : `There are ${String(copies.count)} copies`} of your data now, ${size(copies.kilobytes)}${copies.count === 1 ? '' : ' together'}. ${go ? `${OLD_COPIES_GO}${unmarkedWords(copies.unmarked)}` : `Nothing deletes ${copies.count === 1 ? 'it' : 'them'}.`}`;

/**
 * What both scripts say at their end: `✅ <what is true now>`, or `❌ NOT done. <what is true now>` after a `❌ <why>`. The report holds
 * the reason and the last word.
 */
class Verdict {
  #why: string | undefined;
  #last: string | undefined;

  read(line: string): void {
    const said = /^[✅❌]\s*(.+)$/u.exec(line.trim())?.[1];
    if (said === undefined) return;
    const end = /^NOT done\.\s*(.*)$/u.exec(said)?.[1];
    if (end === undefined && line.trim().startsWith('❌')) this.#why = said.replace(/[.\s]+$/u, '');
    else this.#last = end ?? said;
  }

  words(): string | undefined {
    const said = this.#why === undefined ? this.#last : `${this.#why}. ${this.#last ?? ''}`.trim();
    return said === undefined || /[.!?]$/u.test(said) ? said : `${said}.`;
  }
}

export async function updatePreview(
  way: PreviewWay,
  options: DaemonUpdateOptions,
  deps: PreviewUpdateDeps,
): Promise<number> {
  const { own } = deps;
  const end = async (ok: boolean, message: string): Promise<number> => {
    if (options.report !== undefined)
      await deps.writeReport(
        options.report,
        serializeUpdateReport({
          from: own.version,
          target: own.version,
          outcome: ok ? 'succeeded' : 'failed',
          message,
          finishedAt: instantFromEpochMs(deps.nowMs()),
        }),
      );
    return ok ? 0 : 1;
  };

  if (options.check === true) {
    const newest = await deps.newest();
    const behind = newest === undefined ? undefined : newest.stamp > own.stamp;
    if (options.json === true) deps.out(JSON.stringify({ preview: true, behind: behind ?? null, way: way.kind }));
    else if (behind === undefined)
      deps.out('Could not read which preview is the newest one. Try again in a few minutes.');
    else if (!behind) deps.out('You have the newest preview.');
    else
      deps.out(
        way.kind === 'line'
          ? `A newer preview is there. ${byHand(way.on, deps)}`
          : `A newer preview is there. ${deps.clientName} update puts it in.`,
      );
    return 0;
  }
  if (way.kind === 'line') {
    deps.err(byHand(way.on, deps));
    await end(false, 'This computer is updated by hand.');
    return EXIT.unavailable;
  }
  if (options.yes !== true) {
    if (!deps.interactive) {
      deps.err('Nothing was changed. Pass --yes to confirm off a terminal.');
      return await end(false, 'Nothing was changed: nobody confirmed it.');
    }
    const answer = await deps.ask(
      'Update to the newest preview? Ferretry stops for about a minute, and your ferrets go on running. [y/N]',
    );
    if (!isYes(answer)) {
      deps.out('Nothing was changed.');
      return await end(false, 'Nothing was changed.');
    }
  }

  // Before the update: afterwards another daemon answers, which has only just started. No answer is a no.
  const go = await deps.mayRemoveOldCopies().catch(() => false);
  const job = jobFor(way, own.stamp);
  const verdict = new Verdict();
  let code: number;
  try {
    code = await deps.run(
      go ? { ...job, variables: { ...job.variables, FY_UPDATE_OLD_COPIES: OLD_COPIES_GO } } : job,
      line => {
        verdict.read(line);
        deps.out(line);
      },
    );
  } catch (error) {
    const why = `The update could not start: ${error instanceof Error ? error.message : String(error)}`;
    deps.err(why);
    return await end(false, why);
  }
  // The update stands, whatever becomes of the clean-up: it says its own lines, and a failure of it is one more.
  if (go && code === 0)
    await deps
      .run({ script: 'old-copies.sh', args: [], bin: way.bin, variables: {} }, line => deps.out(line))
      .then(ended => ended === 0 || deps.err('The old copies could not all be deleted. The next update tries again.'))
      .catch(() => deps.err('The old copies could not be looked at. The next update tries again.'));
  const copies = copiesSentence(await deps.copies().catch(() => ({ count: 0, kilobytes: 0 })), go);
  if (copies !== undefined) deps.out(copies);
  const said = verdict.words() ?? (code === 0 ? 'Ferretry is updated.' : 'The update ended without saying how.');
  return await end(code === 0, copies === undefined ? said : `${said} ${copies}`);
}
