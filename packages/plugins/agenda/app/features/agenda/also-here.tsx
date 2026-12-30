/**
 * "ALSO HERE: <title>" RIGHT OVER THE ANSWERS of an open item that carries another ferret's words (docs/agenda.md, "Joining items"). On a phone the tab
 * of such words shows little more than a number, so without this line the owner answers and never sees that somebody brought something. A press opens the tab.
 * On a low screen, or over a phone's keyboard, only the first stands there and says how many more there are: its press brings the row of tabs into sight.
 */
import type { AgendaRound } from '../../lib/agenda-round.ts';
import { joinedTabs } from '../../lib/joined-tabs.ts';
import './also-here.css';

export function AlsoHere({ round, onOpen }: { readonly round: AgendaRound; readonly onOpen: (tab: string) => void }) {
  const brought = joinedTabs(round);
  if (brought.length === 0) return null;
  return (
    <div className="fy-also-here">
      {brought.map((tab, at) => (
        <button
          className="fy-also-here__line"
          data-also-here={tab.id}
          key={tab.id}
          onClick={() => onOpen(tab.id)}
          type="button"
        >
          Also here: <span className="fy-also-here__title">{tab.title}</span>
          {at > 0 || brought.length === 1 ? null : (
            <span className="fy-also-here__more"> and {brought.length - 1} more</span>
          )}
        </button>
      ))}
    </div>
  );
}
