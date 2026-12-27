/**
 * A TOPIC'S TABS WITH PAGES BELOW THEM, PURE (owner, 2026-12-24: "topics should be able to have tabs, subtabs"). It is written in the
 * TITLE and nowhere else: a tab titled "Plan / Costs" lies under "Plan". There is no new field, so a topic stored with it is read by an
 * older build as a flat tab with its whole title, nothing refused and nothing lost.
 *
 * The rule, one level only: the FIRST " / " (a slash with a space on both sides) cuts a title into a group's name and a page's name. A
 * group is there when a tab titled exactly the group's name exists (its own page), or when two or more tabs begin with the name and " / ".
 * One lone "A / B" with no tab "A" stays a flat tab under its whole title. Names agree letter for letter, case aside; the group is shown
 * under the FIRST spelling written. A page's id stays its own: nothing here reads or changes an id.
 *
 * The 80 characters a title may hold (`MAX_TITLE`) count the group's name too, since it is part of the title.
 */

/** What of a tab the grouping reads. */
export interface GroupableTab {
  readonly id: string;
  readonly title: string;
}

/** A page below a group: the tab, and the name shown for it inside the group (the title after the first " / "). */
export interface GroupPage<T extends GroupableTab> {
  readonly tab: T;
  readonly name: string;
}

export type TabGroup<T extends GroupableTab> =
  | { readonly kind: 'flat'; readonly tab: T }
  | {
      readonly kind: 'group';
      /** The group's name, as the FIRST tab that spells it wrote it. */
      readonly name: string;
      /** The tab titled exactly the group's name, when there is one: the group's own page, read first. */
      readonly own: T | undefined;
      /** The pages below it, in the order written. */
      readonly pages: readonly GroupPage<T>[];
    };

const SEPARATOR = ' / ';

/** Case aside, as the names of one group agree. */
const same = (text: string): string => text.toLowerCase();

/** A title cut at its FIRST " / ": both halves must hold something besides spaces, else it is a plain title. */
const cut = (title: string): { readonly parent: string; readonly child: string } | undefined => {
  const at = title.indexOf(SEPARATOR);
  if (at === -1) return undefined;
  const parent = title.slice(0, at).trim();
  const child = title.slice(at + SEPARATOR.length).trim();
  return parent === '' || child === '' ? undefined : { parent, child };
};

/**
 * The tabs as groups and flat tabs, in the order written: a group stands at the place of the first tab that belongs to it, and a page
 * written away from its group is drawn inside it. Nothing is dropped or invented: every tab is exactly once in the result.
 */
export const groupTabs = <T extends GroupableTab>(tabs: readonly T[]): readonly TabGroup<T>[] => {
  // The tabs begin a group by the name they cut at, counted case aside.
  const below = new Map<string, number>();
  for (const tab of tabs) {
    const parts = cut(tab.title);
    if (parts !== undefined) below.set(same(parts.parent), (below.get(same(parts.parent)) ?? 0) + 1);
  }
  // A plain tab (no " / " cut) named like a group is that group's own page: the first one written.
  const owners = new Map<string, T>();
  for (const tab of tabs) {
    if (cut(tab.title) !== undefined) continue;
    const key = same(tab.title.trim());
    if (!owners.has(key)) owners.set(key, tab);
  }
  const isGroup = (key: string): boolean =>
    (below.get(key) ?? 0) >= 2 || (owners.has(key) && (below.get(key) ?? 0) >= 1);

  const result: TabGroup<T>[] = [];
  const open = new Map<string, { name: string; own: T | undefined; pages: GroupPage<T>[] }>();
  const place = (key: string, spelling: string): { name: string; own: T | undefined; pages: GroupPage<T>[] } => {
    const kept = open.get(key);
    if (kept !== undefined) return kept;
    const made = { name: spelling, own: owners.get(key), pages: [] as GroupPage<T>[] };
    open.set(key, made);
    result.push({ kind: 'group', ...made });
    return made;
  };
  for (const tab of tabs) {
    const parts = cut(tab.title);
    if (parts !== undefined) {
      const key = same(parts.parent);
      if (isGroup(key)) {
        place(key, parts.parent).pages.push({ tab, name: parts.child });
        continue;
      }
      result.push({ kind: 'flat', tab });
      continue;
    }
    const key = same(tab.title.trim());
    if (isGroup(key) && owners.get(key) === tab) {
      place(key, tab.title.trim());
      continue;
    }
    result.push({ kind: 'flat', tab });
  }
  return result;
};

/** The group a tab belongs to (as its own page or as a page below), or undefined for a flat tab. */
export const groupOf = <T extends GroupableTab>(
  tabs: readonly T[],
  id: string,
): Extract<TabGroup<T>, { kind: 'group' }> | undefined => {
  for (const each of groupTabs(tabs))
    if (each.kind === 'group' && (each.own?.id === id || each.pages.some(page => page.tab.id === id))) return each;
  return undefined;
};

/** Every tab of a group, own page first, then the pages below in the order written. */
export const groupMembers = <T extends GroupableTab>(group: Extract<TabGroup<T>, { kind: 'group' }>): readonly T[] => [
  ...(group.own === undefined ? [] : [group.own]),
  ...group.pages.map(page => page.tab),
];

/** The page to open when the group's tab is pressed: the page last read there, else its own page, else the first below it. */
export const pageToOpen = <T extends GroupableTab>(
  group: Extract<TabGroup<T>, { kind: 'group' }>,
  lastRead: string | undefined,
): T => {
  const members = groupMembers(group);
  return members.find(tab => tab.id === lastRead) ?? (members[0] as T);
};

/** What the group's tab says: "Plan", or "Plan: Costs" while one of its pages is open (the own page is the group itself). */
export const groupTabLabel = <T extends GroupableTab>(
  group: Extract<TabGroup<T>, { kind: 'group' }>,
  openId: string | undefined,
): string => {
  const page = group.pages.find(each => each.tab.id === openId);
  return page === undefined ? group.name : `${group.name}: ${page.name}`;
};

/** What is spoken for the group's tab: "Plan, 3 pages, open: Costs" (the open one is left out when none of its pages is). */
export const groupSpoken = <T extends GroupableTab>(
  group: Extract<TabGroup<T>, { kind: 'group' }>,
  openId: string | undefined,
): string => {
  const count = groupMembers(group).length;
  const words = `${group.name}, ${count} ${count === 1 ? 'page' : 'pages'}`;
  if (openId !== undefined && group.own?.id === openId) return `${words}, open: ${group.name}`;
  const page = group.pages.find(each => each.tab.id === openId);
  return page === undefined ? words : `${words}, open: ${page.name}`;
};

/** How "What changed" names a tab (after "Tab: "): "Plan, Costs" for a page below a group, "Plan" for its own page, else its title. */
export const changedTabName = <T extends GroupableTab>(tabs: readonly T[], tab: T): string => {
  const group = groupOf(tabs, tab.id);
  if (group === undefined) return tab.title;
  const page = group.pages.find(each => each.tab.id === tab.id);
  return page === undefined ? group.name : `${group.name}, ${page.name}`;
};
