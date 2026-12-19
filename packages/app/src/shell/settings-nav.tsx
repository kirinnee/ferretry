import { ChevronRight } from 'lucide-react';
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { useAskBeforeLeaving } from '../compose/unsaved-guard.tsx';
import { daemonSettingsHref } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { SelectBox, type SelectOption } from '../ui/select-box.tsx';
import { Icon } from './icons.tsx';
import { Link } from './link.tsx';
import {
  DEVICE_BLOCK_HEADING,
  groupSettingsTabs,
  SHELL_PAGES,
  splitTabsByScope,
  type GroupableTab,
  type SettingsScope,
  type ShellPage,
} from './settings-tab.ts';

/** What the nav needs of a tab to list it. */
export interface NavTab extends GroupableTab {
  readonly label: string;
  readonly icon?: string;
  readonly scope?: SettingsScope;
  /** Set on the shell's own pages (Look and feel, This device): they are listed in their group beside the plugins' tabs. */
  readonly page?: ShellPage;
}

/**
 * Where an arrow, Home or End key moves the rail's one tab stop, among `count` links with `index` the focused one (`undefined`
 * for a key the rail does not own, so the browser keeps it). The list does not wrap: a rail with a Machine block under a Device
 * block reads as one column, and a wrap would hide where it ends.
 */
export const railTarget = (key: string, index: number, count: number): number | undefined => {
  if (count === 0) return undefined;
  if (key === 'ArrowDown' || key === 'ArrowRight') return Math.min(count - 1, index + 1);
  if (key === 'ArrowUp' || key === 'ArrowLeft') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return undefined;
};

/** The links of the rail that can be focused now: a group the reader closed hides its links. */
const visibleRailLinks = (rail: HTMLElement): HTMLAnchorElement[] =>
  Array.from(rail.querySelectorAll<HTMLAnchorElement>('a.fy-tab')).filter(
    anchor => anchor.closest('details:not([open])') === null,
  );

/** The shell's own pages as list entries, filed in the device block under their groups. */
const SHELL_TABS: readonly NavTab[] = SHELL_PAGES.map(entry => ({
  plugin: '@shell',
  id: entry.page,
  page: entry.page,
  label: entry.label,
  icon: entry.icon,
  group: entry.group,
  order: entry.order,
  scope: 'device' as const,
}));

/**
 * THE SETTINGS LIST, split by WHERE a setting is kept: a block for this browser (the shell's own pages and every tab that
 * declares `scope: 'device'`) and a block for the machine (every device paired to it sees these). Each block holds its
 * tabs under their titled groups, only the group holding the current tab open. Text is the body colour and icons are
 * muted: the accent is spent on the one current item (a 3px bar and a soft fill), never on every link.
 */
export function SettingsNav({
  daemon,
  machine,
  tabs,
  active,
  shellActive,
  named,
}: {
  readonly daemon: string;
  /** The machine's name, as the second block's heading says it. */
  readonly machine: string;
  readonly tabs: readonly NavTab[];
  readonly active: NavTab | undefined;
  /** One of the shell's own pages is the one open (it is a section of THIS page, so the list keeps its place). */
  readonly shellActive: ShellPage | undefined;
  /** A tab is named by the address (so the list marks it current for assistive tech, not just by colour). */
  readonly named: boolean;
}) {
  const listRef = useRef<HTMLElement>(null);
  // THE RAIL IS ONE TAB STOP (the ARIA roving tabindex): Tab enters on the open page's link, the arrow keys move between the
  // links, Home / End jump, and Tab leaves. `roving` is the link the arrows last moved to; it forgets that when focus leaves the
  // rail, so the next Tab lands on the open page again.
  const [roving, setRoving] = useState<string | undefined>(undefined);
  const router = useRouter();
  const leave = useAskBeforeLeaving();
  const pickerId = useId();
  // The list beside the panel scrolls inside itself: bring the current tab into view by the scroller's own scroll and never the
  // page's (`scrollIntoView` would move every ancestor too). Above the panel (a mid-width window) there is no list to scroll, only
  // the picker below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `active` is when the current tab changes; the effect reads it from the DOM.
  useLayoutEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('.fy-tab--active');
    if (list === null || current === null || current === undefined) return;
    for (const scroller of [current.closest<HTMLElement>('.fy-settings-block'), list]) {
      if (scroller === null || scroller.scrollHeight <= scroller.clientHeight) continue;
      const edge = scroller.getBoundingClientRect();
      const at = current.getBoundingClientRect();
      if (at.bottom > edge.bottom) scroller.scrollTop += at.bottom - edge.bottom + 8;
      else if (at.top < edge.top) scroller.scrollTop -= edge.top - at.top + 8;
    }
  }, [active]);
  const split = splitTabsByScope(tabs);
  const device: readonly NavTab[] = [...SHELL_TABS, ...split.device];
  const machineTabs = split.machine;
  const isCurrent = (candidate: NavTab): boolean =>
    candidate.page === undefined ? candidate === active : candidate.page === shellActive;
  const hrefOf = (tab: NavTab): string =>
    tab.page === undefined ? daemonSettingsHref(daemon, tab.plugin, tab.id) : daemonSettingsHref(daemon, tab.page);
  // The two blocks each group by the same headings; a machine group that shares its heading with a device group says
  // "· machine", so no heading reads twice down the list.
  const deviceHeadings = new Set(groupSettingsTabs(device).map(group => group.label));
  const headingOf = (group: { readonly label: string }, block: 'device' | 'machine'): string =>
    block === 'machine' && deviceHeadings.has(group.label) ? `${group.label} · machine` : group.label;
  const currentTab = [...device, ...machineTabs].find(isCurrent);
  const stopHref = roving ?? hrefOf(currentTab ?? (SHELL_TABS[0] as NavTab));
  const onRailKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const rail = listRef.current;
    const from = event.target instanceof HTMLAnchorElement ? event.target : null;
    if (rail === null || from === null || !from.classList.contains('fy-tab')) return;
    const links = visibleRailLinks(rail);
    const to = railTarget(event.key, links.indexOf(from), links.length);
    const next = to === undefined ? undefined : links[to];
    if (next === undefined) return;
    event.preventDefault();
    setRoving(next.getAttribute('href') ?? undefined);
    next.focus();
  };
  const groups = (list: readonly NavTab[], block: 'device' | 'machine') =>
    groupSettingsTabs(list).map(group => (
      <details key={group.id} className="fy-tab-group" open={block === 'device' || group.tabs.some(isCurrent)}>
        <summary className="fy-tab-group__title">
          {headingOf(group, block)}
          <ChevronRight className="fy-tab-group__chevron" size={16} aria-hidden="true" />
        </summary>
        <div className="fy-tab-group__tabs">
          {group.tabs.map(candidate => (
            <Link
              key={`${candidate.plugin}.${candidate.id}`}
              to={hrefOf(candidate)}
              className={isCurrent(candidate) ? 'fy-tab fy-tab--active' : 'fy-tab'}
              current={isCurrent(candidate) && named}
              tabIndex={hrefOf(candidate) === stopHref ? 0 : -1}
            >
              <Icon name={candidate.icon} />
              {candidate.label}
            </Link>
          ))}
        </div>
      </details>
    ));
  /** The mid-width picker: every page of both blocks, in the same titled groups, as one grouped select that is always fully visible. */
  const optionsOf = (blockTitle: string, list: readonly NavTab[]): SelectOption[] =>
    groupSettingsTabs(list).flatMap(group =>
      group.tabs.map(candidate => ({
        value: hrefOf(candidate),
        label: candidate.label,
        group: `${blockTitle} · ${group.label}`,
      })),
    );
  const pickerOptions = [
    ...optionsOf(DEVICE_BLOCK_HEADING, device),
    ...optionsOf(`${machine} · every device`, machineTabs),
  ];
  return (
    <nav
      ref={listRef}
      className="fy-tabs fy-tabs--grouped fy-settings-nav"
      aria-label="Plugin settings"
      onKeyDown={onRailKeyDown}
      onBlur={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setRoving(undefined);
      }}
    >
      <div className="fy-settings-picker" data-settings-picker="">
        <label className="fy-settings-picker__label" htmlFor={pickerId}>
          Settings page
        </label>
        <SelectBox
          id={pickerId}
          className="fy-settings-picker__select"
          label="Settings page"
          onChange={href => leave(() => router.navigate(href))}
          options={pickerOptions}
          value={hrefOf(currentTab ?? (SHELL_TABS[0] as NavTab))}
        />
      </div>
      <section aria-labelledby="fy-settings-block-device" className="fy-settings-block">
        <p className="fy-settings-block__title" id="fy-settings-block-device">
          {DEVICE_BLOCK_HEADING}
        </p>
        {/* The shell's own pages (Look and feel, This device) are saved in this browser, not on a daemon: they are listed
        in their groups below beside the plugins' tabs, opened INSIDE this page like any other. */}
        {groups(device, 'device')}
      </section>
      {machineTabs.length === 0 ? null : (
        <section aria-labelledby="fy-settings-block-machine" className="fy-settings-block">
          <p className="fy-settings-block__title" id="fy-settings-block-machine">
            {`${machine} · every device`}
          </p>
          {groups(machineTabs, 'machine')}
        </section>
      )}
    </nav>
  );
}
