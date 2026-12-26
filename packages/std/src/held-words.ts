/**
 * The words a rule that holds an AGENT's edit for the owner is written with (`heldForAgents`): which keys changed, what each
 * was and what it is now. One shape for every file such a rule covers (logins, Claude and Codex settings, profiles,
 * runtimes, skills), so a sentence reads the same wherever it is held. Pure and total.
 *
 * EVERYTHING IS SHOWN, OR THERE IS NO ALLOW. Nothing is hidden, cut or counted here: every changed key stands in the words with
 * its whole value, however long. Whether they can be shown is the kernel's to say, in ONE place (`held-for-agents.ts`): words that are
 * too long or that it hides a value in become `plain` and have no Allow. That is why a value stands as `name=value` between
 * curved quotes: the kernel's rule for a value after a credential name reads exactly that.
 */

/** One hold, said twice: `words` for the owner (what is set, whole), `plain` (which keys) for when the words cannot be shown. */
export interface HeldSaying {
  readonly words: string;
  readonly plain: string;
}

/**
 * What a reader does not see or takes for something else: controls, format characters (zero width, direction), every character
 * a font may leave out, the empty braille cell, every blank but the plain space, and a curved quote, which on a card is always ours.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800“”]|(?! )\p{Zs}/gu;
const byNumber = (text: string): string =>
  text
    .split('')
    .map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .join('');
/** Text as JSON writes it, with every such character written by its number. */
const escaped = (value: unknown): string => (JSON.stringify(value) ?? 'null').replace(UNSEEN, byNumber);

/** Whether a text reads as a switch, a number, a list or nothing (`false`, `7`, `[]`), so that without quotes it would look like one. */
const readsAsValue = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};
/** A text a sentence can carry as it is: nothing in it but signs everybody sees, so its end is where it seems to be. */
const standsBare = (text: string): boolean =>
  /^[^\s"'`\\]+$/u.test(text) && text.search(UNSEEN) < 0 && !readsAsValue(text);

/** A value as a sentence shows it: a plain word bare, everything else the way JSON writes it. */
const shown = (value: unknown): string => (typeof value === 'string' && standsBare(value) ? value : escaped(value));

/** One more step of a path: `.key` for a name, `["odd key"]` for a key that is not one. */
const step = (path: string, key: string): string => {
  if (/^[A-Za-z0-9_@/:-]+$/u.test(key)) return path === '' ? key : `${path}.${key}`;
  return `${path}[${escaped(key)}]`;
};

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const same = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/** Every value inside `value` as `path=value`; a list is one value, because its order may be a command line. */
function leaves(path: string, value: unknown): readonly string[] {
  if (isFields(value) && Object.keys(value).length > 0)
    return Object.entries(value).flatMap(([key, inner]) => leaves(step(path, key), inner));
  return [`“${path}=${shown(value)}”`];
}

/** An item that may name the next one (a flag, `X-Api-Key:`, `Bearer`): what stands behind it is never said without it. */
const namesNext = (item: unknown): boolean =>
  typeof item === 'string' && /^-|[:=]$|(?:^|\s)(?:Bearer|Basic)$/iu.test(item);
/** Whether `item`, right behind `before`, would lose its name when said alone; a long flag (`--name`) names itself. */
const needsName = (before: unknown, item: unknown): boolean =>
  namesNext(before) && !(typeof item === 'string' && /^--[A-Za-z]/u.test(item));

/** `short` when it is `long` with items left out and nothing else (the same order), as the items left out; else `undefined`, also when an item left out stood right behind a flag that stays. */
function leftOut(long: readonly unknown[], short: readonly unknown[]): readonly unknown[] | undefined {
  const out: unknown[] = [];
  let at = 0;
  let stayed: unknown;
  for (const item of long) {
    const stays = at < short.length && same(item, short[at]);
    if (stays) at += 1;
    else if (needsName(stayed, item)) return undefined;
    else out.push(item);
    stayed = stays ? item : undefined;
  }
  return at === short.length ? out : undefined;
}

/**
 * How a list changed: items added at its end, items taken out, or (for any other change) the whole list now and before. An
 * item put anywhere but the end is the third kind, because in a command line the place decides; so is one whose flag was there already.
 */
export function listChange(path: string, was: readonly unknown[], now: readonly unknown[]): readonly string[] {
  if (same(was, now)) return [];
  const list = (items: readonly unknown[]): string => items.map(shown).join(' ');
  if (
    was.length > 0 &&
    now.length > was.length &&
    !needsName(was.at(-1), now[was.length]) &&
    same(now.slice(0, was.length), was)
  )
    return [`adds “${list(now.slice(was.length))}” at the end of ${path}`];
  const taken = now.length > 0 && now.length < was.length ? leftOut(was, now) : undefined;
  if (taken !== undefined) return [`takes “${list(taken)}” out of ${path}`];
  if (now.length === 0) return [`takes “${list(was)}” out of ${path}`];
  return [`sets ${path} to “${list(now)}”${was.length === 0 ? '' : ` (it was “${list(was)}”)`}`];
}

/** Every change between two values of one key, each said whole. */
function changes(path: string, was: unknown, now: unknown): readonly string[] {
  if (same(was, now)) return [];
  if (now === undefined) return leaves(path, was).map(leaf => `takes out ${leaf}`);
  if (was === undefined) return leaves(path, now).map(leaf => `sets ${leaf}`);
  if (isFields(was) && isFields(now)) {
    const keys = [...new Set([...Object.keys(was), ...Object.keys(now)])];
    const inner = keys.flatMap(key => changes(step(path, key), was[key], now[key]));
    // The same keys and values in another order: an order can decide (a list of rules by name), so it is said and not dropped.
    return inner.length > 0 ? inner : [`puts the keys of “${path}” in another order`];
  }
  if (Array.isArray(was) && Array.isArray(now)) return listChange(`“${path}”`, was, now);
  return [`sets “${path}=${shown(now)}” (it was “${path}=${shown(was)}”)`];
}

/** The top-level keys of two records whose values differ (added, changed or removed), in the order met. */
function changedKeys(before: Fields, after: Fields): readonly string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => !same(before[key], after[key]));
}

const leadOf = (before: unknown, after: unknown): string =>
  before === undefined ? 'a new' : after === undefined ? 'a deleted' : 'a changed';

/** One hold from everything that changed; empty when nothing did. */
function heldSaying(
  subject: string,
  before: unknown,
  after: unknown,
  said: readonly string[],
  names: readonly string[],
): readonly HeldSaying[] {
  if (said.length === 0) return [];
  const lead = `${leadOf(before, after)} ${subject}`;
  // `plain` is only ever shown without an Allow, so it may leave names out; an odd name is not repeated at all.
  const plain = `${lead} changes ${names
    .slice(0, 8)
    .map(name => (/^[A-Za-z0-9_.-]{1,40}$/u.test(name) ? name : 'a setting with an unusual name'))
    .join(', ')}${names.length > 8 ? ' and more' : ''}`;
  return [{ words: `${lead} ${said.join('; ')}`, plain }];
}

/**
 * The hold for a file whose every top-level key waits for an agent EXCEPT a short list known to be harmless.
 * `harmless(key, was, now)` says whether this one key's change is on that list. Nothing changed outside it, or the
 * same text, is `[]`. A new file is a change of every key it holds; a deleted file (`after` undefined) a removal of each.
 * `subject` reads in the sentence: "a changed <subject> sets ...".
 */
export function heldUnlessHarmless(
  subject: string,
  before: Fields | undefined,
  after: Fields | undefined,
  harmless: (key: string, was: unknown, now: unknown) => boolean = () => false,
): readonly HeldSaying[] {
  const was = before ?? {};
  const now = after ?? {};
  const keys = changedKeys(was, now).filter(key => !harmless(key, was[key], now[key]));
  return heldSaying(
    subject,
    before,
    after,
    keys.flatMap(key => changes(step('', key), was[key], now[key])),
    keys,
  );
}

/** What a settings file is held against: the few top-level settings and launch flags known to be harmless. */
export interface SettingsPolicy {
  /** The harmless top-level `settings` keys, each with the check of the value that makes it so. */
  readonly settings: ReadonlyMap<string, HarmlessValue>;
  /**
   * The launch flags that wait, as the LAUNCH reads the item's words (the plugin's own `launchFlagsKept`, never a second
   * reading here: where two readings differ, a flag would pass the hold and run), in their order, one word each.
   */
  readonly flagsThatWait: (words: readonly string[]) => readonly string[];
}

/** A harmless key's own check of its value, with the one line why the key can start nothing and point nowhere. */
export interface HarmlessValue {
  readonly why: string;
  readonly allows: (value: unknown) => boolean;
}

/** One of a tool's own fixed words. */
export const oneOfWords =
  (...words: readonly string[]): ((value: unknown) => boolean) =>
  value =>
    typeof value === 'string' && words.includes(value);
export const isOnOff = (value: unknown): boolean => typeof value === 'boolean';

/** A model's name as a tool takes it (`claude-opus-5-6[1m]`, `openai/gpt-x`): no blank and no sign a shell reads. */
export const isModelWord = (value: unknown): boolean =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/u.test(value);

interface SettingsFile {
  readonly settings?: Fields | undefined;
  readonly flags?: readonly string[] | undefined;
}

/**
 * The hold for a Claude Code or Codex settings component (`{ description?, settings, flags? }`): EVERY key and flag
 * waits for an agent, taking one out too (a removed permission rule is a guard gone), except the short list in
 * `policy`. Never a list of bad keys: a new harness version adds keys, and an unknown key waits. The ORDER of the flags that
 * wait counts too: the last one of a name wins at the launch.
 */
export function heldSettingsItem(
  subject: string,
  before: SettingsFile | undefined,
  after: SettingsFile | undefined,
  policy: SettingsPolicy,
): readonly HeldSaying[] {
  const was = before?.settings ?? {};
  const now = after?.settings ?? {};
  const keys = changedKeys(was, now).filter(key => {
    const harmless = policy.settings.get(key);
    return harmless === undefined || !(now[key] === undefined || harmless.allows(now[key]));
  });
  const waiting = (file: SettingsFile | undefined): readonly string[] => policy.flagsThatWait(file?.flags ?? []);
  const flags = listChange('the launch flags', waiting(before), waiting(after));
  return heldSaying(
    subject,
    before,
    after,
    [...keys.flatMap(key => changes(step('', key), was[key], now[key])), ...flags],
    [...keys, ...(flags.length === 0 ? [] : ['flags'])],
  );
}
