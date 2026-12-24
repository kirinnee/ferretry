/**
 * A COMPUTER'S SETTING IN ITS CONFIGURATION FILE (`SettingFile`): the value a parsed file means, the file with that one key
 * changed, and the line `fy setting set` prints about it. Both sides read it here: `fy`, which writes the file for a
 * ferret, and the chat's box, which reads the file again and puts the old value back. Pure: the YAML text is read and
 * edited by `@ferretry/std/yaml`, and the daemon alone decides what is valid and what waits for the owner.
 */
import type { SettableDecl, SettingFile } from './settables.ts';

type Mapping = Readonly<Record<string, unknown>>;

const mappingOf = (value: unknown): Mapping =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Mapping) : {};

const at = (root: unknown, key: readonly string[]): unknown =>
  key.reduce<unknown>((value, part) => mappingOf(value)[part], root);

const digitsOf = (step: number): number => (String(step).split('.')[1] ?? '').length;

/** What a file means for a setting. */
export interface FileSetting {
  /** Its value as a word of the setting; absent when the file holds something the setting has no word for. */
  readonly value?: string;
  /** The key is not in the file, so `value` is what a file without it means. */
  readonly absent: boolean;
}

/** The value of `decl` in a parsed file (`undefined` or `null` for an empty one). */
export function settingInFile({ value, stored }: SettableDecl, root: unknown): FileSetting {
  const found = stored === undefined ? undefined : at(root, stored.key);
  if (found === undefined || found === null)
    return { absent: true, ...(stored?.unset === undefined ? {} : { value: stored.unset }) };
  const word = ((): string | undefined => {
    if (value.kind === 'number') {
      // A number finer than the setting's step has no word here: rounded, an Undo would put back another one.
      const written = typeof found === 'number' ? found.toFixed(digitsOf(value.step)) : '';
      return Number(written) === found ? written : undefined;
    }
    if (value.kind === 'switch') return typeof found === 'boolean' ? (found ? 'on' : 'off') : undefined;
    if (typeof found !== 'string') return undefined;
    return value.kind !== 'choice' || value.options.some(option => option.id === found) ? found : undefined;
  })();
  return { absent: false, ...(word === undefined ? {} : { value: word }) };
}

/** `root` with `key` set to `value`, or without it; a mapping left empty goes too, so a file is as it was before. */
const withKey = (root: Mapping, [first = '', ...rest]: readonly string[], value: unknown): Mapping => {
  const { [first]: old, ...others } = root;
  const next = rest.length === 0 ? value : withKey(mappingOf(old), rest, value);
  const empty = next === undefined || (value === undefined && Object.keys(mappingOf(next)).length === 0);
  return empty ? others : { ...root, [first]: next };
};

/**
 * The parsed file with the setting at `word`, or without its key (`null`: it was not there before). Every other key stays;
 * {@link SettingFile.clears} go, because they speak of the value that was replaced.
 */
export function fileWithSetting({ value, stored }: SettableDecl, root: unknown, word: string | null): Mapping {
  const { key, clears = [] } = stored as SettingFile;
  const typed =
    word === null ? undefined : value.kind === 'number' ? Number(word) : value.kind === 'switch' ? word === 'on' : word;
  return [...clears].reduce<Mapping>(
    (file, gone) => withKey(file, gone, undefined),
    withKey(mappingOf(root), key, typed),
  );
}

/** What `fy setting set` did to one computer's setting. */
export interface SettingAnswer {
  readonly name: string;
  /** The value before, `null` when the key was not in the file. */
  readonly old: string | null;
  /** The value now; left out of a text: the chat keeps only the first 2 KiB of an answer. */
  readonly value?: string;
  /** A text's {@link settingMark} instead: enough to see whether the file still holds what this command wrote. */
  readonly mark?: string;
}

/** A short fingerprint of a text (cyrb53). It tells two texts apart and proves nothing about who wrote one. */
export function settingMark(text: string): string {
  let [high, low] = [0xdeadbeef, 0x41c6ce57];
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return (4294967296 * (2097151 & low) + (high >>> 0)).toString(36);
}

const MARK = 'fy-setting ';

/** The one line (the first ones, for the same 2 KiB) of `fy setting set`'s answer that the app reads. JSON, so a value of several lines stays on it. */
export const settingAnswerLine = ({ name, old, value, mark }: SettingAnswer): string =>
  `${MARK}${JSON.stringify({ name, old, ...(value === undefined ? {} : { value }), ...(mark === undefined ? {} : { mark }) })}`;

const readAnswer = (line: string): SettingAnswer | undefined => {
  let read: unknown;
  try {
    read = JSON.parse(line);
  } catch {
    return undefined;
  }
  const { name, old, value, mark } = mappingOf(read);
  return typeof name === 'string' &&
    (old === null || typeof old === 'string') &&
    (value === undefined || typeof value === 'string') &&
    (mark === undefined || typeof mark === 'string')
    ? { name, old, ...(value === undefined ? {} : { value }), ...(mark === undefined ? {} : { mark }) }
    : undefined;
};

/**
 * Every answer line in what a command printed, the last one of a setting winning. It is A CLAIM: any program can print
 * such a line, so a reader checks the values against the list, reads the present value from the file itself, and shows the
 * old one as what a press would do.
 */
export function settingAnswersIn(printed: string): readonly SettingAnswer[] {
  const found = new Map<string, SettingAnswer>();
  for (const line of printed.split('\n')) {
    const start = line.indexOf(MARK);
    const answer = start === -1 ? undefined : readAnswer(line.slice(start + MARK.length));
    if (answer === undefined) continue;
    found.delete(answer.name);
    found.set(answer.name, answer);
  }
  return [...found.values()];
}
