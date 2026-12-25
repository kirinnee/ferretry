/**
 * The write rule of a NEW write for a key beside its word (see `key-beside-word.ts` for the rule itself): the findings of a
 * document, by place and digest, in the shape of {@link findFlagSecrets}' so the same new-only comparison applies.
 */
import { keyBesideWordRanges, KEY_MIN_LENGTH, mapEntryRanges, USER_PROGRAMS_NOT_PASSWORD } from './key-beside-word.ts';
import {
  findFlagSecrets,
  findRawSecrets,
  flagDigest,
  type FlagFinding,
  rawTextSecretLine,
  walkDocument,
} from './write-rule.ts';

/** A key found beside its word: where, the digest of name and value (in memory only), and the NAME it sits beside. */
export interface KeyFinding extends FlagFinding {
  readonly name: string;
}

/** The name in front of `at` in a text (for the digest): what the value is a value OF. */
function nameBefore(text: string, at: number): string {
  const head = text.slice(Math.max(0, at - 80), at);
  return (
    /([A-Za-z_][A-Za-z0-9_.-]*)[ \t]*[:=][ \t]*["']?(?:(?:Bearer|Basic|Token)[ \t]+["']?)?$/u.exec(head)?.[1] ?? 'user'
  );
}

/**
 * Every key beside its word in a document, by place and digest, for the write rule of a NEW write. Same shape as
 * {@link findFlagSecrets}' findings, so a write is refused only for a finding the text already in effect does not hold:
 * the digest is of the name and the value, in memory only, never returned or logged.
 *
 * Every string is read as text; a list of strings is also read as a command line, so `-u` and `name:pass` in two items
 * are seen (the value is judged without a program, but never in a list that starts with a program that takes no password
 * there). Linear in the document.
 */
export function findKeysBesideWords(document: unknown, min: number = KEY_MIN_LENGTH): readonly KeyFinding[] {
  const found = new Map<string, KeyFinding>();
  const add = (path: readonly (string | number)[], name: string, value: string): void => {
    const digest = flagDigest(name, value);
    found.set(JSON.stringify([path, digest]), { path, digest, name });
  };
  walkDocument(document, (value, path, parent) => {
    if (typeof value !== 'string') return;
    const here = [...path];
    const before = Array.isArray(parent) ? (parent[(path.at(-1) as number) - 1] as unknown) : undefined;
    const previous = typeof before === 'string' ? before : undefined;
    const denied =
      Array.isArray(parent) &&
      parent.slice(0, 3).some(item => typeof item === 'string' && USER_PROGRAMS_NOT_PASSWORD.has(item));
    for (const [from, to] of keyBesideWordRanges(value, denied ? undefined : previous, min))
      add(here, nameBefore(value, from), value.slice(from, to));
    // The value of a map entry (`headers: {Authorization: "Bearer …"}`): the entry's own name is the word beside it.
    const entry = parent !== null && typeof parent === 'object' && !Array.isArray(parent) ? path.at(-1) : undefined;
    if (typeof entry === 'string')
      for (const [from, to] of mapEntryRanges(entry, value, min)) add(here, entry, value.slice(from, to));
  });
  return [...found.values()];
}

/** A text one of whose lines a write would be refused for: the line (1-based, when one can be named) and the NAME beside it. */
export interface RefusedTextLine {
  /** The first line that can be named; absent when only the text as a whole is refused. */
  readonly line?: number;
  readonly name?: string;
}

/**
 * Whether a person's own text (their rules, a CLAUDE.md) would be refused whole when it is written into a config file as a
 * `text`: any of the three write rules (a secret in a flag, a raw secret, a key beside its word) finding something in it, or
 * a line of its raw text that looks like a secret, line by line. Answers the FIRST such line and the NAME beside it, never the value, so an
 * import can leave the text out with one sentence and bring the rest. `undefined` when the text would be written.
 */
export function refusedTextLine(text: string): RefusedTextLine | undefined {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').replace(/\r$/u, '');
    const [first] = keyBesideWordRanges(line);
    if (first !== undefined) return { line: index + 1, name: nameBefore(line, first[0]) };
    if (
      findFlagSecrets({ text: line }).length > 0 ||
      findRawSecrets({ text: line }).length > 0 ||
      rawTextSecretLine(line) !== undefined
    )
      return { line: index + 1 };
  }
  // The write judges the text as a WHOLE too (`password:` with the key on the next line): the same three rules and the raw
  // text scan, so a text refused there is never passed here.
  const whole = { text };
  const wholeLine = rawTextSecretLine(text);
  if (wholeLine !== undefined) return { line: wholeLine };
  if (findFlagSecrets(whole).length > 0 || findRawSecrets(whole).length > 0 || findKeysBesideWords(whole).length > 0)
    return {};
  return undefined;
}
