/**
 * WHICH TABS A ROW OF A GIVEN WIDTH CAN SHOW WHOLE. A row is one line and never shows half a label: the tabs that fit stay (in
 * order), the rest go behind a "More" button, and the tab on show is always among those drawn, taking the place of the last one that
 * fits (so choosing a tab from "More" puts it in the row). `widths` are the tabs' own widths, `gap` the space between two, `room` the
 * width the row has once the button (`more`, with its own gap) is reserved. A row not measured yet (`room` of 0 or less) shows every
 * tab, and the first tab is never hidden.
 */
export function fitTabs<Tab extends { readonly key: string }>(
  tabs: readonly Tab[],
  widths: ReadonlyMap<string, number>,
  active: string,
  { room, gap, more }: { readonly room: number; readonly gap: number; readonly more: number },
): { readonly shown: readonly Tab[]; readonly hidden: readonly Tab[] } {
  const widthOf = (tab: Tab): number => widths.get(tab.key) ?? 0;
  const span = (list: readonly Tab[]): number =>
    list.reduce((sum, tab) => sum + widthOf(tab), 0) + gap * Math.max(0, list.length - 1);
  if (room <= 0 || span(tabs) <= room + more + gap) return { shown: tabs, hidden: [] };
  const chosen: Tab[] = [];
  for (const tab of tabs) {
    if (chosen.length > 0 && span([...chosen, tab]) > room) break;
    chosen.push(tab);
  }
  const current = tabs.find(tab => tab.key === active);
  if (current !== undefined && !chosen.includes(current)) {
    while (chosen.length > 1 && span([...chosen, current]) > room) chosen.pop();
    chosen.push(current);
  }
  return { shown: chosen, hidden: tabs.filter(tab => !chosen.includes(tab)) };
}
