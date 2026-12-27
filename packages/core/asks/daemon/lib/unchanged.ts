/**
 * UNCHANGED FIELDS (pure): a whole write that left a field word for word as it was says so, or says it still holds.
 *
 * Compared: premise, context, whereWeAre, basis and around (an item's), recommendation, the options (as one), the form fields (as one) and each tab by its name.
 * NOT compared: the title (it should stay), links, `after`. An empty field is never "unchanged".
 * Only a ferret's own `put` is checked (never a plugin, the machine or a create).
 */

const COMPARED_FIELDS = [
  'premise',
  'context',
  'whereWeAre',
  'basis',
  'around',
  'recommendation',
  'options',
  'fields',
] as const;
export type ComparedField = (typeof COMPARED_FIELDS)[number];

/** What is compared of an item: text fields, the options and form fields as one stable string each, tabs by name. */
export interface Compared {
  readonly premise?: string | undefined;
  readonly context?: string | undefined;
  readonly whereWeAre?: string | undefined;
  readonly basis?: string | undefined;
  readonly around?: string | undefined;
  readonly recommendation?: string | undefined;
  readonly options?: readonly unknown[] | undefined;
  readonly fields?: readonly unknown[] | undefined;
  readonly tabs?: readonly { readonly name: string; readonly body: string }[] | undefined;
}

const squash = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const asText = (value: Compared[ComparedField]): string =>
  value === undefined ? '' : typeof value === 'string' ? squash(value) : JSON.stringify(value);

/** The names of the fields that are non-empty and word for word the same, tabs as `tab:<name>`. */
export function unchangedFields(stored: Compared, written: Compared): readonly string[] {
  const same: string[] = [];
  for (const name of COMPARED_FIELDS) {
    const before = asText(stored[name]);
    if (before !== '' && before === asText(written[name])) same.push(name);
  }
  for (const tab of written.tabs ?? []) {
    const before = stored.tabs?.find(each => each.name === tab.name);
    if (before !== undefined && squash(before.body) !== '' && squash(before.body) === squash(tab.body))
      same.push(`tab:${tab.name}`);
  }
  return same;
}

/** Whether the write changes any compared field, the title or anything else the caller counts. */
export const changedAnything = (stored: Compared, written: Compared): boolean =>
  COMPARED_FIELDS.some(name => asText(stored[name]) !== asText(written[name])) ||
  JSON.stringify(stored.tabs ?? []) !== JSON.stringify(written.tabs ?? []);

/**
 * The sentence for a write that changed something and left fields as they were without saying they still hold, or the sentence for a
 * claim that is wrong, or `undefined`. `claimed` is what `--still-true` / `stillTrue:` listed. `changed` is whether the whole write
 * changes anything at all (a write that changes nothing is "no change", never refused here).
 */
export function stillTrueProblem(
  unchanged: readonly string[],
  claimed: readonly string[],
  changed: boolean,
  binary = 'fy',
  id = '<id>',
): string | undefined {
  const known = new Set<string>([...COMPARED_FIELDS]);
  for (const name of claimed) {
    if (name === 'all' || name === '*' || name === '')
      return 'say which fields still hold, by name (for example --still-true premise,context); never all of them';
    if (!known.has(name) && !name.startsWith('tab:'))
      return `${name} is not a field that can be named: ${COMPARED_FIELDS.join(', ')} or tab:<name>`;
    if (!unchanged.includes(name)) return `${name} changed (or is empty), so it cannot be called still true`;
  }
  if (!changed) return undefined;
  const missing = unchanged.filter(name => !claimed.includes(name));
  if (missing.length === 0) return undefined;
  return `Not written: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} word for word what ${missing.length === 1 ? 'it was' : 'they were'}. If still true, say so: \`${binary} agenda put ${id} --file f --still-true ${missing.join(',')}\`. If not, rewrite ${missing.length === 1 ? 'it' : 'them'}.`;
}

/** A new round that asks a choice or a form again with the same question and the same options (Got it after Got it is fine). */
export function askedAgain(
  answered: {
    readonly type: string;
    readonly question?: string | undefined;
    readonly options?: readonly unknown[] | undefined;
  },
  next: {
    readonly type: string;
    readonly question?: string | undefined;
    readonly options?: readonly unknown[] | undefined;
  },
): boolean {
  if (answered.type !== next.type) return false;
  if (answered.type !== 'choice' && answered.type !== 'form') return false;
  return (
    squash(answered.question ?? '') === squash(next.question ?? '') &&
    JSON.stringify(answered.options ?? []) === JSON.stringify(next.options ?? [])
  );
}

/** What is compared of an item document (the old-kind item's words): its premise is `why`; `whereWeAre` lives in a tab. */
export const comparedOfDocument = (document: {
  readonly why: string;
  readonly context?: string | undefined;
  readonly recommendation?: string | undefined;
  readonly options?: readonly unknown[] | undefined;
  readonly fields?: readonly unknown[] | undefined;
  readonly tabs: readonly { readonly name: string; readonly body: string }[];
}): Compared => ({
  premise: document.why,
  context: document.context,
  recommendation: document.recommendation,
  options: document.options,
  fields: document.fields,
  tabs: document.tabs,
});
