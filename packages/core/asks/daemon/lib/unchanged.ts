/**
 * UNCHANGED FIELDS (pure): a whole write that left a field word for word as it was is written, and the ferret reads one line that names it.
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

/** The words a ferret may type for a compared field besides its own name: an item file says `recommended` where the compare says `recommendation`. */
const ALIASES: Readonly<Record<string, string>> = { recommended: 'recommendation' };

/**
 * What a ferret reads under its write when it left parts as they were: nothing is asked of it. `claimed` is what `--still-true` listed (a part it
 * named is not told); `undefined` when nothing changed at all, or nothing stayed.
 */
export function unchangedLine(
  unchanged: readonly string[],
  claimed: readonly string[],
  changed: boolean,
): string | undefined {
  const named = new Set(claimed.map(name => ALIASES[name] ?? name));
  const left = unchanged.filter(name => !named.has(name));
  if (!changed || left.length === 0) return undefined;
  return `Left as before: ${left.join(', ')}. If that is not true any more, write it again.`;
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
