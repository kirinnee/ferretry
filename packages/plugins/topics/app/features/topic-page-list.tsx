/**
 * THE SMALL LIST UNDER A GROUP'S TAB ("Plan" with pages below it): the group's own page first, then its pages, the open one ticked. It stands
 * under the tab (never a sheet that covers the page), and ONE press away closes it: a press beside it (which does nothing else on the page),
 * Escape, or beginning to scroll. A choice opens the page and closes the list. Words and tokens only; at most eight rows high, then it scrolls
 * in itself.
 */
import type { GroupableTab, TabGroup } from '@ferretry/core-asks/contract/v2';
import { groupMembers } from '@ferretry/core-asks/contract/v2';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type Group<T extends GroupableTab> = Extract<TabGroup<T>, { readonly kind: 'group' }>;

/** What a page of the group is called in the list: its own page by the group's name, the others by the part after the slash. */
const nameIn = <T extends GroupableTab>(group: Group<T>, tab: T): string =>
  group.own?.id === tab.id ? group.name : (group.pages.find(page => page.tab.id === tab.id)?.name ?? tab.title);

export function TopicPageList<T extends GroupableTab>({
  group,
  openId,
  anchor,
  onChoose,
  onClose,
}: {
  readonly group: Group<T>;
  /** The page that is open now, if it is one of the group. */
  readonly openId: string | undefined;
  /** The tab the list hangs under. */
  readonly anchor: HTMLElement | null;
  readonly onChoose: (id: string) => void;
  readonly onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ readonly left: number; readonly top: number }>({ left: 0, top: 0 });
  // Under the tab, its left edge, pushed in when it would leave the page.
  useLayoutEffect(() => {
    const at = anchor?.getBoundingClientRect();
    const width = box.current?.offsetWidth ?? 220;
    if (at === undefined) return;
    setPlace({ left: Math.max(8, Math.min(at.left, window.innerWidth - width - 8)), top: at.bottom + 6 });
  }, [anchor]);
  useEffect(() => {
    const keys = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    // Beginning to scroll the page closes it (a touch that moves, the wheel, a scroll of the page).
    const away = (): void => onClose();
    document.addEventListener('keydown', keys);
    window.addEventListener('scroll', away, { passive: true, capture: true });
    window.addEventListener('touchmove', away, { passive: true });
    return () => {
      document.removeEventListener('keydown', keys);
      window.removeEventListener('scroll', away, { capture: true });
      window.removeEventListener('touchmove', away);
    };
  }, [onClose]);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[aria-current="true"], button')?.focus();
  }, []);
  return (
    <>
      {/* A press beside the list closes it and lands on nothing below. */}
      <div aria-hidden="true" className="fy-topic-pagelist__beside" data-pagelist-beside="" onClick={onClose} />
      <div
        aria-label={`Pages of ${group.name}`}
        className="fy-topic-pagelist"
        data-pagelist={group.name}
        ref={box}
        role="menu"
        style={{ left: place.left, top: place.top }}
      >
        {groupMembers(group).map(tab => (
          <button
            aria-current={tab.id === openId ? 'true' : undefined}
            className="fy-topic-pagelist__row"
            data-pagelist-page={tab.id}
            key={tab.id}
            onClick={() => onChoose(tab.id)}
            role="menuitem"
            type="button"
          >
            <span aria-hidden="true" className="fy-topic-pagelist__tick">
              {tab.id === openId ? '✓' : ''}
            </span>
            <span className="fy-topic-pagelist__name">{nameIn(group, tab)}</span>
          </button>
        ))}
      </div>
    </>
  );
}
