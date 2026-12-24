/**
 * The write rule of a NEW write for a key beside its word (see `key-beside-word.ts` for the rule itself): the findings of a
 * document, by place and digest, in the shape of {@link findFlagSecrets}' so the same new-only comparison applies.
 */
import { keyBesideWordRanges, KEY_MIN_LENGTH, USER_PROGRAMS_NOT_PASSWORD } from './key-beside-word.ts';
import { flagDigest, type FlagFinding, walkDocument } from './write-rule.ts';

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
  });
  return [...found.values()];
}
