/**
 * "COPY SETTINGS TO…", THE PURE HALF (Projects design, "Same project elsewhere").
 *
 * What a copy would carry, what it leaves out and why, the diff a machine's owner reads before applying, and which
 * machines a copy may go to. Nothing here reads or writes anything: the files come in as values, the plan goes out as one.
 */
import { readConfigText, setConfigKey } from '@ferretry/std/yaml';
import {
  carriedText,
  carriesNothing,
  COPYABLE_SETTINGS,
  type CopyableSetting,
  copyRefusal,
  type SettingsCopyFile,
} from '../../contract/index.ts';
import type { MachineChip, ProjectGroup } from './machine-groups.ts';

/** One of a project's settings files as the config route answered it. */
export interface ReadCopyFile {
  readonly collection: CopyableSetting;
  readonly exists: boolean;
  readonly text: string;
  /** How many problems the daemon listed with it (a hidden value, a broken file). */
  readonly issues: number;
  /** The read itself was refused or failed: that is NOT an absent file. */
  readonly failed?: boolean;
}

interface LeftOut {
  readonly collection: CopyableSetting;
  readonly reason: string;
}

/** What a copy sends, and what it leaves out with the reason. A file the project does not have is neither. */
export interface CopyPlan {
  readonly send: readonly SettingsCopyFile[];
  readonly leftOut: readonly LeftOut[];
}

export const COLLECTION_LABELS: Readonly<Record<CopyableSetting, string>> = {
  projects: 'Project settings',
  'loop-projects': 'Loop and review rules',
};

export const LEFT_OUT_READ_FAILED = 'it could not be read just now, so it is not sent';
export const LEFT_OUT_NOT_WHOLE =
  'the machine does not show all of it (a value in it is hidden), so it is not sent rather than sent with a gap';

/** Said on every copy: the one thing that is never copied, and where it is chosen. */
export const ACCOUNT_NOT_COPIED = 'The GitHub account is not copied. Pick the account on the other machine.';
/** Said on every copy: what the owner of the other machine will see. */
export const HELD_THERE =
  'Nothing changes there yet. Its owner reads the changes and confirms. A rule that widens what ferrets may do waits for them again.';

/** Which files go and which stay, in the order the contract lists them. */
export const planCopy = (files: readonly ReadCopyFile[]): CopyPlan => {
  const send: SettingsCopyFile[] = [];
  const leftOut: LeftOut[] = [];
  for (const collection of COPYABLE_SETTINGS) {
    const file = files.find(entry => entry.collection === collection);
    if (file === undefined) continue;
    if (file.failed === true) leftOut.push({ collection, reason: LEFT_OUT_READ_FAILED });
    else if (!file.exists || file.text.trim() === '') continue;
    else if (file.issues > 0) leftOut.push({ collection, reason: LEFT_OUT_NOT_WHOLE });
    else {
      const refusal = copyRefusal(file.text);
      if (refusal !== undefined) leftOut.push({ collection, reason: refusal });
      else {
        const text = carriedText(file.text);
        if (!carriesNothing(text)) send.push({ collection, text });
      }
    }
  }
  return { send, leftOut };
};

/** The exact text shown and applied: project setup belongs to the receiving machine, including when it is absent. */
export const proposedText = (file: SettingsCopyFile, current: string): string => {
  if (file.collection !== 'projects') return file.text;
  const text = carriedText(file.text);
  const read = readConfigText(current);
  if (!read.ok) throw new Error('This machine’s project settings could not be read. Read again before applying.');
  const value = read.read.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !('setup' in value)) return text;
  return setConfigKey(text, 'setup', value.setup);
};

export interface DiffLine {
  readonly kind: 'same' | 'add' | 'del';
  readonly text: string;
}

const linesOf = (text: string): readonly string[] => {
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/**
 * The lines of `after` against `before`, each marked kept, added or removed. A longest-common-subsequence walk: a settings
 * file is a few dozen lines, so the table is small. No file at all reads as every line added.
 */
export const lineDiff = (before: string, after: string): readonly DiffLine[] => {
  const a = linesOf(before);
  const b = linesOf(after);
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (table[i] as number[])[j] =
        a[i] === b[j]
          ? ((table[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((table[i + 1] as number[])[j] as number, (table[i] as number[])[j + 1] as number);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] as string });
      i++;
      j++;
    } else if (
      i < a.length &&
      (j === b.length || ((table[i + 1] as number[])[j] as number) >= ((table[i] as number[])[j + 1] as number))
    ) {
      out.push({ kind: 'del', text: a[i] as string });
      i++;
    } else {
      out.push({ kind: 'add', text: b[j] as string });
      j++;
    }
  }
  return out;
};

/** Whether applying would change anything. */
export const changes = (diff: readonly DiffLine[]): boolean => diff.some(line => line.kind !== 'same');

/** `3 lines added, 1 removed`, or `No change`. */
export const diffSummary = (diff: readonly DiffLine[]): string => {
  const added = diff.filter(line => line.kind === 'add').length;
  const removed = diff.filter(line => line.kind === 'del').length;
  if (added === 0 && removed === 0) return 'No change';
  const parts = [
    added > 0 ? `${String(added)} ${added === 1 ? 'line' : 'lines'} added` : undefined,
    removed > 0 ? `${String(removed)} removed` : undefined,
  ];
  return parts.filter(part => part !== undefined).join(', ');
};

/** The machines a copy from `sourceDaemon` may go to: every other chip of the row, in the row's order. */
export const copyTargets = (group: ProjectGroup | undefined, sourceDaemon: string): readonly MachineChip[] =>
  (group?.chips ?? []).filter(chip => chip.daemon !== sourceDaemon);

/** Whether a chip can be sent to now: the machine answers and its project is not archived. */
export const canReceive = (chip: MachineChip): boolean => chip.reachable && chip.project.archivedAt === undefined;

/** The sentence under a target that cannot take a copy. */
export const cannotReceiveWhy = (chip: MachineChip): string =>
  !chip.reachable ? `${chip.machine} is not answering` : `${chip.machine} has archived this project`;
