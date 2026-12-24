/**
 * The repository's settings documents as the PIN carries them (docs/repo-trust.md › The pin), made safe to JOIN. Pure.
 *
 * Live, Claude reads each settings file on its own, and a file with a broken value loses only that value. The pin joins the files into
 * ONE settings file (`layerSettings` in the Claude harness: lists add up, a later value replaces an earlier one, the first of equal
 * rules is kept), and MEASURED on Claude Code 2.1.327 and 2.1.353 that is not the same thing:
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
 * (a "holder"), every exception rule of every document is left out ({@link settled}). With one holder the pin is what live is (a one-slash
 * exception beside its own deny opens nothing live either: measured equal). The one case that is STRICTER than live is a file with its own deny
 * plus exception beside a second file that also denies or asks something; it is never looser. A
 * document that lost anything for its shape does not carry its allow either. Allow rules are never otherwise touched, and an exception in
 * `allow` was measured to open nothing.
 */

const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(item => typeof item === 'string');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `Read(!…)` and `Edit(!…)` in every spelling of the path (`!x`, `!/x`, `!~/x`, `!//x`); an escaped `Read(\!x)` and every other tool are not. */
const EXCEPTION = /^(Read|Edit)\(!/u;

/**
 * The settings fields a report may NAME: fixed words of ours. Anything else (another key, an event, a variable) is text of the
 * repository and would reach the ferret's instructions and the log unmasked, so it is called "a setting".
 */
const NAMED = new Set(['permissions', 'hooks', 'model', 'env', 'sandbox']);
const named = (key: string): string => (NAMED.has(key) ? key : 'a setting');

/** One value of a document that was left out of the pin because of its shape: which file, and which field (never the value). */
interface PinInvalid {
  readonly file: string;
  readonly field: string;
}

/**
 * The text fields each handler type needs (MEASURED on Claude Code 2.1.327 and 2.1.353: a type that is not one of these five, or one of
 * these without its field, makes Claude drop the whole pinned launch settings file; a good one of each works on both).
 */
const HANDLER_FIELDS: Readonly<Record<string, readonly string[]>> = {
  command: ['command'],
  http: ['url'],
  mcp_tool: ['server', 'tool'],
  prompt: ['prompt'],
  agent: ['prompt'],
};

/**
 * Whether a handler goes into the pin as it is (a handler that does not is LEFT OUT whole): an object of a known type with the text fields
 * of its type ({@link HANDLER_FIELDS}), a text `if` and a numeric `timeout` when they are there. A `timeout` of 0 or below is left out too:
 * MEASURED, live Claude skips that handler (its guard does not run), and pinned it stops every call. Other fields (`args`, headers, …) are
 * the handler's own and are carried as they are.
 */
function isHandler(handler: unknown): boolean {
  if (!isRecord(handler) || typeof handler.type !== 'string' || !Object.hasOwn(HANDLER_FIELDS, handler.type))
    return false;
  if (!(HANDLER_FIELDS[handler.type] ?? []).every(field => typeof handler[field] === 'string')) return false;
  if (handler.if !== undefined && typeof handler.if !== 'string') return false;
  return (
    handler.timeout === undefined ||
    (typeof handler.timeout === 'number' && Number.isFinite(handler.timeout) && handler.timeout > 0)
  );
}

/**
 * The hook groups of one event that Claude accepts (MEASURED: each of these makes it drop the whole launch settings file): a group is an
 * object, its `matcher` is text when there is one, its `hooks` is a list of handlers ({@link isHandler}). A group with a broken handler
 * loses that handler only.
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

/**
 * The settings whose shape is known, checked on their own (also when no other file holds the field): `env` and `sandbox` are objects,
 * `sandbox.filesystem` and `sandbox.network` too, `sandbox.filesystem.denyRead` and `denyWrite` are lists of text. A broken one is left out,
 * so it can neither stop Claude making any call nor, standing in a LOWER file, push out the real one of a higher file.
 */
function knownShapes(next: Record<string, unknown>, fields: Set<string>): void {
  if ('env' in next && !isRecord(next.env)) {
    delete next.env;
    fields.add('env');
  }
  if (!('sandbox' in next)) return;
  if (!isRecord(next.sandbox)) {
    delete next.sandbox;
    fields.add('sandbox');
    return;
  }
  const sandbox: Record<string, unknown> = { ...next.sandbox };
  for (const key of ['filesystem', 'network'] as const) {
    if (key in sandbox && !isRecord(sandbox[key])) {
      delete sandbox[key];
      fields.add('sandbox');
    }
  }
  if (isRecord(sandbox.filesystem)) {
    const filesystem: Record<string, unknown> = { ...sandbox.filesystem };
    for (const key of ['denyRead', 'denyWrite'] as const) {
      const list = filesystem[key];
      if (!(key in filesystem) || isTextList(list)) continue;
      fields.add('sandbox');
      // These lists only deny: keep every entry that is text (a deny is never dropped for a broken neighbour), leave out the rest.
      if (Array.isArray(list)) filesystem[key] = list.filter(item => typeof item === 'string');
      else delete filesystem[key];
    }
    sandbox.filesystem = filesystem;
  }
  next.sandbox = sandbox;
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
      if ('additionalDirectories' in permissions && !isTextList(permissions.additionalDirectories)) {
        delete permissions.additionalDirectories;
        fields.add('permissions.additionalDirectories');
      }
      for (const key of ['deny', 'ask'] as const) {
        const list = permissions[key];
        if (Array.isArray(list)) permissions[key] = keepLast(list as string[]);
      }
      next.permissions = permissions;
    }
  }
  knownShapes(next, fields);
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
  const kept: [string, unknown][] = [];
  for (const [key, inner] of Object.entries(value)) {
    const before = Object.hasOwn(earlier, key) ? earlier[key] : undefined;
    const where = top ?? key;
    if ((isRecord(before) && !isRecord(inner)) || (Array.isArray(before) && !Array.isArray(inner))) {
      dropped.push(named(where));
      continue;
    }
    kept.push([key, isRecord(before) && isRecord(inner) ? steady(inner, before, where, dropped) : inner]);
  }
  return Object.fromEntries(kept);
}

/** The shape of what the join holds after this document: objects stay objects (merged), lists stay lists. Own keys only: a key of the repository named `__proto__` is an ordinary key. */
function shape(into: Record<string, unknown>, value: Record<string, unknown>): Record<string, unknown> {
  const out = new Map<string, unknown>(Object.entries(into));
  for (const [key, inner] of Object.entries(value)) {
    const held = out.get(key);
    if (isRecord(inner)) out.set(key, shape(isRecord(held) ? held : {}, inner));
    else if (Array.isArray(inner)) out.set(key, []);
    else if (!isRecord(held) && !Array.isArray(held)) out.set(key, inner);
  }
  return Object.fromEntries(out);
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
