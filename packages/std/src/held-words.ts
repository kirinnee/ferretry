/**
 * The words a rule that holds an AGENT's edit for the owner is written with (`heldForAgents`): which key changed and what
 * it points at, never a secret's value. One shape for every file the rule covers (logins, Claude and Codex settings), so
 * a sentence reads the same wherever it is held. Pure and total.
 *
 * What is shown of a value: an address as its scheme and host only (its path and query may carry a token); an
 * environment variable by NAME; a `${secret:NAME}` reference by name; a command, a helper, a rule or a flag as written,
 * cut short. The kernel passes every sentence through its own masking afterwards (`held-for-agents.ts`), and a sentence it
 * will not clear is replaced by the plain one; nothing here is a second masking.
 */

/** One hold, said twice: `words` for the owner (what starts or is reached), `plain` (which kind of thing and the file). */
export interface HeldSaying {
  readonly words: string;
  readonly plain: string;
}

const DEPTH = 6;
const CLIP = 80;
const LEAVES_SHOWN = 5;

const clip = (text: string, limit = CLIP): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);

/** The scheme and host of an address written as text, or `undefined` when the text is not one. */
export function originOf(text: string): string | undefined {
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) return undefined;
  try {
    const parsed = new URL(text);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
}

/** Every `${secret:NAME}` name a text mentions, in order. */
export function secretNamesIn(text: string): readonly string[] {
  return [...text.matchAll(/\$\{secret:([A-Za-z0-9_.-]+)\}/gu)].map(match => match[1] as string);
}

/** Every leaf of a value as `path -> JSON text`; an array index is written `[n]`. Deeper than {@link DEPTH} is one leaf. */
export function leavesOf(value: unknown, path = '', depth = 0): ReadonlyMap<string, string> {
  const leaves = new Map<string, string>();
  const walk = (item: unknown, at: string, level: number): void => {
    if (item === null || typeof item !== 'object' || level >= DEPTH) {
      leaves.set(at, JSON.stringify(item) ?? 'null');
      return;
    }
    const entries = Array.isArray(item)
      ? item.map((child, index): [string, unknown] => [`${at}[${String(index)}]`, child])
      : Object.entries(item as Readonly<Record<string, unknown>>).map(([key, child]): [string, unknown] => [
          at === '' ? key : `${at}.${key}`,
          child,
        ]);
    if (entries.length === 0) leaves.set(at, JSON.stringify(item));
    for (const [childPath, child] of entries) walk(child, childPath, level + 1);
  };
  walk(value, path, depth);
  return leaves;
}

/** The top-level keys of two records whose values differ (added, changed or removed), in the order met. */
export function changedKeys(
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
): readonly string[] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return keys.filter(key => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]));
}

const SECRETISH = /key|token|secret|password|passwd|credential|auth/iu;

/** One leaf, said safely: `path` and what it now points at. `gone` marks a leaf the edit removed. */
export function describeLeaf(path: string, jsonText: string | undefined, gone: boolean): string {
  if (gone) return `${path} (removed)`;
  const value: unknown = jsonText === undefined ? undefined : JSON.parse(jsonText);
  if (typeof value !== 'string') return path;
  const names = secretNamesIn(value);
  const origin = originOf(value.replace(/\$\{secret:[^}]*\}/gu, 'x'));
  if (origin !== undefined) return `${path} -> ${origin}${names.length === 0 ? '' : ` (with secret ${names.join(', ')})`}`;
  if (names.length > 0) return `${path} (secret ${names.join(', ')})`;
  const last = path.split('.').pop() ?? path;
  // An environment value is shown by its name only, as is anything named like a credential.
  if (path.startsWith('env.') || path.includes('.env.') || SECRETISH.test(last)) return path;
  return `${path} = ${clip(value)}`;
}

/** The changed leaves of one top-level key, as sentences, capped; `[]` when the key did not change. */
export function describeKey(
  key: string,
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
): string {
  const was = leavesOf(before?.[key], key);
  const now = leavesOf(after?.[key], key);
  const parts: string[] = [];
  for (const [path, text] of now) if (was.get(path) !== text) parts.push(describeLeaf(path, text, false));
  for (const [path] of was) if (!now.has(path)) parts.push(describeLeaf(path, undefined, true));
  if (parts.length === 0) return key;
  const shown = parts.slice(0, LEAVES_SHOWN).join('; ');
  return parts.length > LEAVES_SHOWN ? `${shown}; and ${String(parts.length - LEAVES_SHOWN)} more` : shown;
}

/**
 * The hold for a file whose every top-level key waits for an agent EXCEPT a short list known to be harmless.
 * `harmless(key, before, after)` says whether this one key's change is on that list. Nothing changed outside it, or the
 * same text, is `[]`. A new file is a change of every key it holds; a deleted file (`after` undefined) a removal of each.
 * `subject` reads in the sentence: "a changed <subject> ...".
 */
export function heldUnlessHarmless(
  subject: string,
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>> | undefined,
  harmless: (key: string, before: unknown, after: unknown) => boolean,
): readonly HeldSaying[] {
  if (before === undefined && after === undefined) return [];
  const keys = changedKeys(before, after).filter(key => !harmless(key, before?.[key], after?.[key]));
  if (keys.length === 0) return [];
  const lead = before === undefined ? 'a new' : after === undefined ? 'a deleted' : 'a changed';
  const said = keys.map(key => describeKey(key, before, after));
  const shown = said.join('; ');
  return [
    {
      words: `${lead} ${subject} ${after === undefined ? 'takes away' : 'sets'}: ${clip(shown, 360)}`,
      plain: `${lead} ${subject} changes: ${keys.map(key => clip(key, 40)).join(', ')}`,
    },
  ];
}

/** One launch flag as the launch reads it: its name, and the value that follows when the flag takes one. */
export interface FlagUnit {
  readonly name: string;
  readonly value?: string;
}

/** The flag words of a settings file cut into units: `--flag value` and `--flag=value` are one unit each. */
export function flagUnits(flags: readonly string[], takesValue: (name: string) => boolean): readonly FlagUnit[] {
  const units: FlagUnit[] = [];
  for (let index = 0; index < flags.length; index += 1) {
    const word = flags[index] as string;
    const equals = word.startsWith('-') ? word.indexOf('=') : -1;
    if (equals > 0) units.push({ name: word.slice(0, equals), value: word.slice(equals + 1) });
    else if (takesValue(word) && index + 1 < flags.length) {
      units.push({ name: word, value: flags[index + 1] as string });
      index += 1;
    } else units.push({ name: word });
  }
  return units;
}

const unitKey = (unit: FlagUnit): string => `${unit.name}\u0000${unit.value ?? ''}`;

/** The units added or taken out between two flag lists (a unit moved or repeated counts as it is met). */
export function changedFlagUnits(before: readonly FlagUnit[], after: readonly FlagUnit[]): readonly FlagUnit[] {
  const left = new Map<string, number>();
  for (const unit of before) left.set(unitKey(unit), (left.get(unitKey(unit)) ?? 0) + 1);
  const added: FlagUnit[] = [];
  for (const unit of after) {
    const count = left.get(unitKey(unit)) ?? 0;
    if (count > 0) left.set(unitKey(unit), count - 1);
    else added.push(unit);
  }
  const taken = before.filter(unit => {
    const count = left.get(unitKey(unit)) ?? 0;
    if (count <= 0) return false;
    left.set(unitKey(unit), count - 1);
    return true;
  });
  return [...added, ...taken];
}

const describeUnit = (unit: FlagUnit): string => {
  if (unit.value === undefined) return clip(unit.name, 40);
  const origin = originOf(unit.value);
  const names = secretNamesIn(unit.value);
  return `${clip(unit.name, 40)} ${origin ?? (names.length > 0 ? `(secret ${names.join(', ')})` : clip(unit.value))}`;
};

/** What a settings file is held against: the few top-level settings and launch flags known to be harmless. */
export interface SettingsPolicy {
  /** Top-level `settings` keys whose change is harmless while the value stays a plain string, number or boolean. */
  readonly harmlessSettings: ReadonlySet<string>;
  /** Whether a launch flag word takes the next word as its value. */
  readonly takesValue: (name: string) => boolean;
  /** Whether a flag, with its value, is on the harmless list. */
  readonly harmlessFlag: (unit: FlagUnit) => boolean;
}

/**
 * A plain word: the form a model name, an effort level or a theme takes (letters, digits, `.` `_` `:` `/` `-`, spaces and
 * square brackets for `[1m]`; it starts with a letter or digit). Anything with a quote, a dollar, a backtick, a pipe, a
 * semicolon, a backslash or a newline is not one, so a harmless key set to a command line waits.
 */
export const isPlainWord = (text: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._:/[\] -]{0,63}$/u.test(text);

/** A scalar in the form the harmless keys take: a boolean, a number, or a plain word; or nothing at all. */
const plainScalar = (value: unknown): boolean =>
  value === undefined ||
  typeof value === 'boolean' ||
  typeof value === 'number' ||
  (typeof value === 'string' && isPlainWord(value));

/**
 * The hold for a Claude Code or Codex settings component (`{ description?, settings, flags? }`): EVERY key and flag
 * waits for an agent, taking one out too (a removed permission rule is a guard gone), except the short list in
 * `policy`. Never a list of bad keys: a new harness version adds keys, and an unknown key waits.
 */
export function heldSettingsItem(
  subject: string,
  before: { readonly settings?: Readonly<Record<string, unknown>>; readonly flags?: readonly string[] } | undefined,
  after: { readonly settings?: Readonly<Record<string, unknown>>; readonly flags?: readonly string[] } | undefined,
  policy: SettingsPolicy,
): readonly HeldSaying[] {
  if (before === undefined && after === undefined) return [];
  const was = before?.settings ?? {};
  const now = after?.settings ?? {};
  const keys = changedKeys(was, now).filter(
    key => !(policy.harmlessSettings.has(key) && plainScalar(was[key]) && plainScalar(now[key])),
  );
  const unitsBefore = flagUnits(before?.flags ?? [], policy.takesValue);
  const unitsAfter = flagUnits(after?.flags ?? [], policy.takesValue);
  const flags = changedFlagUnits(unitsBefore, unitsAfter).filter(unit => !policy.harmlessFlag(unit));
  // The exact ORDER counts: the flags that are not harmless, in the order they stand, must be the ones that stood. A reorder
  // of them (same flags, other order) changes what the launch reads, so it waits.
  const standing = (units: readonly FlagUnit[]): string =>
    JSON.stringify(units.filter(unit => !policy.harmlessFlag(unit)).map(unit => [unit.name, unit.value]));
  const reordered = flags.length === 0 && standing(unitsBefore) !== standing(unitsAfter);
  if (keys.length === 0 && flags.length === 0 && !reordered) return [];
  const lead = before === undefined ? 'a new' : after === undefined ? 'a deleted' : 'a changed';
  const said = [
    ...keys.map(key => describeKey(key, was, now)),
    ...flags.slice(0, LEAVES_SHOWN).map(unit => `flag ${describeUnit(unit)}`),
    ...(flags.length > LEAVES_SHOWN ? [`and ${String(flags.length - LEAVES_SHOWN)} more flags`] : []),
    ...(reordered ? ['the launch flags in another order'] : []),
  ];
  return [
    {
      words: `${lead} ${subject} ${after === undefined ? 'takes away' : 'sets'}: ${clip(said.join('; '), 360)}`,
      plain: `${lead} ${subject} changes: ${[...keys.map(key => clip(key, 40)), ...flags.slice(0, LEAVES_SHOWN).map(unit => clip(unit.name, 40)), ...(reordered ? ['the order of its launch flags'] : [])].join(', ')}`,
    },
  ];
}
