import { type AgendaItem, agendaTabs, findAgendaTab } from '@ferretry/core-asks/contract';
import { agendaReference } from './reference.ts';

/**
 * `fy agenda show <id> --tab <name>`: one tab's words exactly as written, so a ferret can change them and write the tab
 * back whole. `main` (or its name) is where the item stands now; `body` (or its name) is the full picture of an older item; any
 * other name or id is a tab of the ferret's own.
 */
export const tabText = (item: AgendaItem, ref: string): string => {
  const tabs = agendaTabs(item);
  // By name first, then by id: the same rule an edit names a tab by (`findAgendaTab`).
  const tab = tabs[findAgendaTab(tabs, ref)];
  if (tab === undefined) {
    const names = agendaTabs(item).map(each => `"${each.name}" (${each.id})`);
    throw new Error(
      names.length === 0
        ? `${agendaReference(item.id)} has no tabs yet`
        : `${agendaReference(item.id)} has no tab "${ref}": its tabs are ${names.join(', ')}`,
    );
  }
  if (tab.kind === 'main') return tab.whereWeAre ?? '';
  return tab.body;
};
