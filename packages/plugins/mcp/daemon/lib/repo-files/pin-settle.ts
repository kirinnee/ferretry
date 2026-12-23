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
 *  - an odd value in one file (`"deny": null`, `"deny": "x"`, `"allow": "x"`, `"permissions": null`, `"hooks": "x"`, `"hooks": {"PreToolUse": "x"}`,
 *    `"model": 3`) replaces or poisons the joined value: the other file's deny is lost, an approved hook never runs, or Claude makes no
 *    call at all.
 *
 * So, in the pin only, never in what is shown or approved: odd values are left out ({@link sanitized}); the equal rules of a list keep
 * the LAST ({@link keepLast}); and when TWO OR MORE documents hold rules in deny or ask (a "holder"), every exception rule of every
 * document is left out ({@link settled}). With one holder the pin is exactly what live is. This is at worst STRICTER than live (the
 * one case: a file with its own deny plus exception, beside a second file that also denies or asks something), never looser. Allow
 * rules are never otherwise touched, and an exception in `allow` was measured to open nothing.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `Read(!…)` and `Edit(!…)` in every spelling of the path (`!x`, `!/x`, `!~/x`, `!//x`); an escaped `Read(\!x)` and every other tool are not. */
const EXCEPTION = /^(Read|Edit)\(!/u;

/** What a document looks like once its odd values are out (the same object when it had none). */
function sanitized(document: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...document };
  if ('model' in next && typeof next.model !== 'string') delete next.model;
  if ('hooks' in next) {
    if (!isRecord(next.hooks)) delete next.hooks;
    else next.hooks = Object.fromEntries(Object.entries(next.hooks).filter(([, groups]) => Array.isArray(groups)));
  }
  if ('permissions' in next) {
    if (!isRecord(next.permissions)) delete next.permissions;
    else {
      const permissions: Record<string, unknown> = { ...next.permissions };
      let odd = false;
      for (const key of ['deny', 'ask', 'allow'] as const) {
        if (!(key in permissions)) continue;
        const list = permissions[key];
        if (!Array.isArray(list)) {
          delete permissions[key];
          odd = true;
        } else if (list.some(rule => typeof rule !== 'string')) {
          odd = true;
          if (key !== 'allow') permissions[key] = list.filter(rule => typeof rule === 'string');
        }
      }
      // Anything odd in a document's permissions: its allow is not carried (that can only tighten).
      if (odd) delete permissions.allow;
      for (const key of ['deny', 'ask'] as const) {
        const list = permissions[key];
        if (Array.isArray(list)) permissions[key] = keepLast(list as string[]);
      }
      next.permissions = permissions;
    }
  }
  return JSON.stringify(next) === JSON.stringify(document) ? document : next;
}

/** A list without its repeats, each rule where its LAST copy stood (live, the last of equal rules counts). */
const keepLast = (rules: readonly string[]): string[] => rules.filter((rule, at) => rules.lastIndexOf(rule) === at);

const rulesOf = (document: Record<string, unknown>, key: 'deny' | 'ask'): readonly unknown[] => {
  const permissions = document.permissions;
  const list = isRecord(permissions) ? permissions[key] : undefined;
  return Array.isArray(list) ? list : [];
};

export interface PinLeftOut {
  /** How many exception rules were left out. */
  readonly count: number;
  /** The files they stood in (names only, never a rule). */
  readonly files: readonly string[];
}

/**
 * The documents to pin, in order, each with its file name; the exception rules left out when more than one document holds deny or ask rules.
 * A document that needs no change is returned as the same object.
 */
export function settled(items: readonly { readonly file: string; readonly document: Record<string, unknown> }[]): {
  readonly documents: readonly Record<string, unknown>[];
  readonly leftOut?: PinLeftOut;
} {
  const clean = items.map(({ file, document }) => ({ file, document: sanitized(document) }));
  const holders = clean.filter(
    ({ document }) => rulesOf(document, 'deny').length + rulesOf(document, 'ask').length > 0,
  );
  if (holders.length < 2) return { documents: clean.map(({ document }) => document) };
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
  return count === 0 ? { documents } : { documents, leftOut: { count, files } };
}
