import { ChevronRight } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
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
            >
              <Icon name={candidate.icon} />
              {candidate.label}
            </Link>
          ))}
        </div>
      </details>
    ));
  const currentTab = [...device, ...machineTabs].find(isCurrent);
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
    <nav ref={listRef} className="fy-tabs fy-tabs--grouped fy-settings-nav" aria-label="Plugin settings">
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
