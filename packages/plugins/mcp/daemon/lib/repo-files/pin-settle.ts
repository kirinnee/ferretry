/**
 * The repository's settings documents as the PIN carries them (docs/repo-trust.md › The pin), made safe to JOIN. Pure.
 *
 * Live, Claude reads each settings file on its own, and a file with a broken value loses only that value. The pin joins the files into
 * ONE settings file (`layerSettings` in the Claude harness: lists add up, a later value replaces an earlier one, the first of equal
 * rules is kept), and MEASURED on Claude Code 2.1.327 that is not the same thing:
 *
 *  - an exception rule (`Read(!private/open.txt)`) opens only rules of its OWN file live; joined, it also opens what another file denies,
 *    so the pin would be LOOSER than live;
 *  - the first of equal rules is kept, but live the LAST one counts, so `[deny p, Read(!p/open), deny p]` opens `p/open` once joined;
 *  - a broken value in one file replaces the other file's object or list (`"deny": null`, `"permissions": null`, `"hooks": "x"`, `"sandbox": null`,
 *    `"env": 5`: the other file's deny, hooks, sandbox or env are lost) or, for a few fields Claude checks, makes Claude drop the WHOLE
 *    launch settings file with no call at all (`"model": 3`, a `deny`, `ask` or `allow` that is no list, a hook whose shape is wrong).
 *
 * So, in the pin only, never in what is shown or approved: a value that is no object never replaces an object and one that is no list never
 * replaces a list, at every depth ({@link steady}); the fields Claude checks are checked here too ({@link sanitized}), a hook included
 * ({@link hookGroups}); the equal rules of a list keep the LAST ({@link keepLast}); and when TWO OR MORE documents hold rules in deny or ask
 * (a "holder"), every exception rule of every document is left out ({@link settled}). With one holder the pin is what live is, except that
 * a one-slash exception is not anchored (rule-paths.ts) and so is stricter. All of it is at worst STRICTER than live, never looser. A
 * document that lost anything for its shape does not carry its allow either. Allow rules are never otherwise touched, and an exception in
 * `allow` was measured to open nothing.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `Read(!…)` and `Edit(!…)` in every spelling of the path (`!x`, `!/x`, `!~/x`, `!//x`); an escaped `Read(\!x)` and every other tool are not. */
const EXCEPTION = /^(Read|Edit)\(!/u;

/**
 * The settings fields a report may NAME: fixed words of ours. Anything else (another key, an event, a variable) is text of the
 * repository and would reach the ferret's instructions and the log unmasked, so it is called "a setting".
 */
const NAMED = new Set(['permissions', 'hooks', 'model']);
const named = (key: string): string => (NAMED.has(key) ? key : 'a setting');

/** One value of a document that was left out of the pin because of its shape: which file, and which field (never the value). */
interface PinInvalid {
  readonly file: string;
  readonly field: string;
}

const isHandler = (handler: unknown): boolean =>
  isRecord(handler) &&
  typeof handler.type === 'string' &&
  (handler.type !== 'command' || typeof handler.command === 'string') &&
  (handler.if === undefined || typeof handler.if === 'string') &&
  (handler.timeout === undefined || typeof handler.timeout === 'number');

/**
 * The hook groups of one event that Claude accepts (MEASURED: each of these makes it drop the whole launch settings file): a group is an
 * object, its `matcher` is text when there is one, its `hooks` is a list of handlers, each an object with a text `type`, a text `command`
 * for a command, a text `if` and a numeric `timeout` when they are there. A group with a broken handler loses that handler only.
 */
function hookGroups(groups: readonly unknown[]): { readonly groups: unknown[]; readonly dropped: boolean } {
  let dropped = false;
  const kept: unknown[] = [];
  for (const group of groups) {
    if (
      !isRecord(group) ||
      (group.matcher !== undefined && typeof group.matcher !== 'string') ||
      !Array.isArray(group.hooks)
    ) {
      dropped = true;
      continue;
    }
    const handlers = group.hooks.filter(isHandler);
    if (handlers.length !== group.hooks.length) {
      dropped = true;
      kept.push({ ...group, hooks: handlers });
    } else kept.push(group);
  }
  return { groups: kept, dropped };
}

/** A list without its repeats, each rule where its LAST copy stood (live, the last of equal rules counts). One pass, from the end. */
function keepLast(rules: readonly string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (let at = rules.length - 1; at >= 0; at -= 1) {
    const rule = rules[at] as string;
    if (seen.has(rule)) continue;
    seen.add(rule);
    kept.push(rule);
  }
  return kept.reverse();
}

/** What a document looks like once the fields Claude checks are checked (the same object when nothing was left out), and what was left out. */
function sanitized(document: Record<string, unknown>): {
  readonly document: Record<string, unknown>;
  readonly fields: Set<string>;
} {
  const next: Record<string, unknown> = { ...document };
  const fields = new Set<string>();
  if ('model' in next && typeof next.model !== 'string') {
    delete next.model;
    fields.add('model');
  }
  if ('hooks' in next) {
    if (!isRecord(next.hooks)) {
      delete next.hooks;
      fields.add('hooks');
    } else {
      const events: [string, unknown][] = [];
      for (const [event, groups] of Object.entries(next.hooks)) {
        if (!Array.isArray(groups)) {
          fields.add('hooks');
          continue;
        }
        const checked = hookGroups(groups);
        if (checked.dropped) fields.add('hooks');
        events.push([event, checked.groups]);
      }
      next.hooks = Object.fromEntries(events);
    }
  }
  if ('permissions' in next) {
    if (!isRecord(next.permissions)) {
      delete next.permissions;
      fields.add('permissions');
    } else {
      const permissions: Record<string, unknown> = { ...next.permissions };
      for (const key of ['deny', 'ask', 'allow'] as const) {
        if (!(key in permissions)) continue;
        const list = permissions[key];
        if (!Array.isArray(list)) {
          delete permissions[key];
          fields.add(`permissions.${key}`);
        } else if (list.some(rule => typeof rule !== 'string')) {
          fields.add(`permissions.${key}`);
          if (key !== 'allow') permissions[key] = list.filter(rule => typeof rule === 'string');
        }
      }
      for (const key of ['deny', 'ask'] as const) {
        const list = permissions[key];
        if (Array.isArray(list)) permissions[key] = keepLast(list as string[]);
      }
      next.permissions = permissions;
    }
  }
  return { document: JSON.stringify(next) === JSON.stringify(document) ? document : next, fields };
}

/**
 * A value that is no object never replaces an object, and one that is no list never replaces a list, at every depth: the join would let
 * it wipe what an EARLIER document holds. `earlier` is the shape of everything before this document (objects as objects, lists as `[]`).
 */
function steady(
  value: Record<string, unknown>,
  earlier: Record<string, unknown>,
  top: string | undefined,
  dropped: string[],
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const before = earlier[key];
    const where = top ?? key;
    if ((isRecord(before) && !isRecord(inner)) || (Array.isArray(before) && !Array.isArray(inner))) {
      dropped.push(top === undefined ? named(where) : where);
      continue;
    }
    kept[key] = isRecord(before) && isRecord(inner) ? steady(inner, before, where, dropped) : inner;
  }
  return kept;
}

/** The shape of what the join holds after this document: objects stay objects (merged), lists stay lists. */
function shape(into: Record<string, unknown>, value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...into };
  for (const [key, inner] of Object.entries(value)) {
    if (isRecord(inner)) out[key] = shape(isRecord(out[key]) ? (out[key] as Record<string, unknown>) : {}, inner);
    else if (Array.isArray(inner)) out[key] = [];
    else if (!isRecord(out[key]) && !Array.isArray(out[key])) out[key] = inner;
  }
  return out;
}

const rulesOf = (document: Record<string, unknown>, key: 'deny' | 'ask'): readonly unknown[] => {
  const permissions = document.permissions;
  const list = isRecord(permissions) ? permissions[key] : undefined;
  return Array.isArray(list) ? list : [];
};

export interface PinLeftOut {
  /** The exception rules left out: how many, and the files they stood in (names only, never a rule). */
  readonly exceptions: { readonly count: number; readonly files: readonly string[] };
  /** The values left out for their shape: file and a fixed field name, never the value. */
  readonly invalid: readonly PinInvalid[];
}

const rules = (count: number): string => (count === 1 ? '1 rule' : `${count} rules`);

/** What was left out, in plain sentences (names and numbers, never a rule or a value): for the ferret and for the log. */
export function leftOutSentences(leftOut: PinLeftOut): readonly string[] {
  const said: string[] = [];
  const { count, files } = leftOut.exceptions;
  if (count > 0)
    said.push(
      `${rules(count)} starting with ! (${count === 1 ? 'an exception' : 'exceptions'} to a deny or ask) in ${files.join(', ')} ${count === 1 ? 'was' : 'were'} left out, because more than one settings file denies or asks about something and the exceptions cannot be told apart once the files are joined.`,
    );
  for (const { file, field } of leftOut.invalid.slice(0, 6))
    said.push(`The value of ${field} in ${file} is not valid and was left out.`);
  if (leftOut.invalid.length > 6)
    said.push(`${leftOut.invalid.length - 6} more values were left out for the same reason.`);
  return said;
}

/**
 * The documents to pin, in order (lowest precedence first), each with its file name: values that would wipe another file's or break the
 * launch left out, and the exception rules left out when more than one document holds deny or ask rules. A document that needs no
 * change is returned as the same object.
 */
export function settled(items: readonly { readonly file: string; readonly document: Record<string, unknown> }[]): {
  readonly documents: readonly Record<string, unknown>[];
  readonly leftOut?: PinLeftOut;
} {
  const invalid: PinInvalid[] = [];
  let earlier: Record<string, unknown> = {};
  const clean = items.map(({ file, document }) => {
    const checked = sanitized(document);
    const fields = checked.fields;
    const dropped: string[] = [];
    const stable = steady(checked.document, earlier, undefined, dropped);
    for (const field of dropped) fields.add(field);
    let result: Record<string, unknown> = dropped.length === 0 ? checked.document : stable;
    if (fields.size > 0) {
      for (const field of fields) invalid.push({ file, field });
      // A document that lost anything for its shape does not carry its allow (that can only tighten).
      if (isRecord(result.permissions) && 'allow' in result.permissions) {
        const { allow: _dropped, ...rest } = result.permissions;
        result = { ...result, permissions: rest };
      }
    }
    earlier = shape(earlier, result);
    return { file, document: result };
  });
  const said = (count: number, files: readonly string[]) =>
    count === 0 && invalid.length === 0 ? undefined : { exceptions: { count, files }, invalid };
  const holders = clean.filter(
    ({ document }) => rulesOf(document, 'deny').length + rulesOf(document, 'ask').length > 0,
  );
  if (holders.length < 2) {
    const leftOut = said(0, []);
    return { documents: clean.map(({ document }) => document), ...(leftOut === undefined ? {} : { leftOut }) };
  }
  let count = 0;
  const files: string[] = [];
  const documents = clean.map(({ file, document }) => {
    let removed = 0;
    const permissions: Record<string, unknown> = isRecord(document.permissions) ? { ...document.permissions } : {};
    for (const key of ['deny', 'ask'] as const) {
      const list = rulesOf(document, key);
      const kept = list.filter(rule => !(typeof rule === 'string' && EXCEPTION.test(rule)));
      if (kept.length !== list.length) {
        removed += list.length - kept.length;
        permissions[key] = kept;
      }
    }
    if (removed === 0) return document;
    count += removed;
    files.push(file);
    return { ...document, permissions };
  });
  const leftOut = said(count, files);
  return leftOut === undefined ? { documents } : { documents, leftOut };
}
