import type { ProjectNeed, ProjectNeedItem, ProjectNeedReading } from '../../../contract/index.ts';

/** The kinds of thing the strip counts, in the order it shows them. */
const NEED_KINDS = ['asks', 'checks'] as const;
export type NeedKind = (typeof NEED_KINDS)[number];

/** What each source has said so far. A kind that has not said anything yet is read as `loading`. */
export type NeedsReading = Readonly<Partial<Record<NeedKind, ProjectNeedReading>>>;

export const NO_NEEDS: NeedsReading = {};

/** `1 ask`, `2 asks`. */
export const asksWords = (count: number): string => `${count} ${count === 1 ? 'ask' : 'asks'}`;

/** `1 red check`, `3 red checks`. */
export const checksWords = (count: number): string => `${count} red ${count === 1 ? 'check' : 'checks'}`;

const COUNT_WORDS: Readonly<Record<NeedKind, (count: number) => string>> = { asks: asksWords, checks: checksWords };
const SOURCE_WORDS: Readonly<Record<NeedKind, string>> = { asks: 'asks', checks: 'PRs' };

/** What the strip draws for one kind: a count to tap, and/or one short line saying what could not be read yet. */
export interface NeedItem {
  readonly id: NeedKind;
  /** A count to press (a source that cannot name each thing). */
  readonly button?: { readonly words: string; readonly to: string };
  /** Each thing by its name, one row each (a source that can). */
  readonly rows?: readonly ProjectNeedItem[];
  readonly note?: string;
}

const counted = (kind: NeedKind, need: ProjectNeed | undefined) =>
  need !== undefined && need.items === undefined && need.count > 0
    ? { words: COUNT_WORDS[kind](need.count), to: need.to }
    : undefined;

const named = (need: ProjectNeed | undefined): readonly ProjectNeedItem[] | undefined =>
  need?.items === undefined || need.items.length === 0 ? undefined : need.items;

/**
 * The strip's items. Every offered source is one of four (ready, failed, hidden, loading): a ready zero and a hidden source
 * draw nothing, a loading one says it is checking only once it has been silent for a while (before that it draws nothing), a failed one says it could not check (beside the last count it knew), and
 * a ready count is a button. No items at all means every offered source is ready and zero or has not answered yet, and the strip is not on the page.
 */
export const needItems = (offered: readonly NeedKind[], reading: NeedsReading, silent = false): readonly NeedItem[] =>
  offered.flatMap((id): readonly NeedItem[] => {
    const source = reading[id] ?? { state: 'loading' as const };
    if (source.state === 'hidden') return [];
    // A source that has not answered draws NOTHING at first: a box that said "Checking PRs… Checking asks…" came and went while the page
    // filled and moved everything under it twice. Once it has been silent for a while (`silent`) it says so, else a slow read would look
    // like "nothing needs you".
    if (source.state === 'loading') return silent ? [{ id, note: `Checking ${SOURCE_WORDS[id]}…` }] : [];
    if (source.state === 'failed') {
      const last = counted(id, source.last);
      const rows = named(source.last);
      return [
        {
          id,
          note: `Couldn’t check ${SOURCE_WORDS[id]}`,
          ...(last === undefined ? {} : { button: last }),
          ...(rows === undefined ? {} : { rows }),
        },
      ];
    }
    const button = counted(id, source.need);
    const rows = named(source.need);
    return button === undefined && rows === undefined
      ? []
      : [{ id, ...(button === undefined ? {} : { button }), ...(rows === undefined ? {} : { rows }) }];
  });

/** The whole strip's counts as a sentence ("2 asks, 1 red check"), or `null` when no source has a count to say. */
export const needsSentence = (reading: NeedsReading): string | null => {
  const parts = NEED_KINDS.flatMap(kind => {
    const source = reading[kind];
    return source?.state === 'ready' && source.need.count > 0 ? [COUNT_WORDS[kind](source.need.count)] : [];
  });
  return parts.length === 0 ? null : parts.join(', ');
};

const sameNeed = (a: ProjectNeed | undefined, b: ProjectNeed | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.count === b.count &&
    a.to === b.to &&
    a.more === b.more &&
    JSON.stringify(a.items ?? null) === JSON.stringify(b.items ?? null));

/**
 * Whether two reports say the same thing, by VALUE. A source that draws again reports again, and a strip that took every
 * report as news would draw again too, so equal reports are no news: the strip keeps the one it has (a loop of draws and
 * reports ends at the first repeat).
 */
export const sameReading = (a: ProjectNeedReading | undefined, b: ProjectNeedReading | undefined): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.state !== b.state) return false;
  if (a.state === 'ready' && b.state === 'ready') return sameNeed(a.need, b.need);
  if (a.state === 'failed' && b.state === 'failed') return sameNeed(a.last, b.last);
  return true;
};
