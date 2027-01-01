/** The ferret workspace owns one instance store across desktop and phone layouts. */

import type { PanelIntent } from '@ferretry/kernel/manifest';
import type { PanelRef } from '../layout/engine.ts';
import { currentPanelId } from '../layout/layout.ts';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ResizeHandle } from '../ui/resize-handle.tsx';
import { useTabOrientation } from '../ui/tab-orientation.ts';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';
import { FerretWorkspaceActionsProvider } from './ferret-workspace-actions.tsx';
import {
  addressNamesFile,
  type AgentProcessFacts,
  CHAT_TAB,
  isStandingPanel,
  type NewTabChoice,
  newTabChoices,
  panelKey,
  panelPlaced,
  panelsOf,
  phoneTabs,
  phoneChipId,
  revealPanel,
  STANDING_PANEL,
} from './ferret-workspace-model.ts';
import { useSidePanelRequests } from './side-panel-request.ts';
import { SideTabRow } from './side-tab-row.tsx';
import { ownTabOf, usePanelReveal } from './panel-reveal.ts';
import { usePhoneTabPlace } from './phone-tab-place.ts';
import { sidePaneOpen } from './side-pane-open.ts';
import { sideColumnId } from './side-pane-toggle.tsx';
import { sideExpand, useSideExpand } from './side-expand.ts';
import { PanelSlot, useSlotPanels, useSlotPanelUsable } from './views.tsx';
import { WorkspaceInstances } from './workspace-instances.ts';
import { WorkspaceInstancesProvider, useWorkspaceInstances } from './workspace-instances-context.tsx';

const INSTANCE_PANELS = ['terminals', 'browser'];
/**
 * The panels mounted before anybody opens them: those whose own reads make the tab row — the open terminals, browser pages and
 * phones are tabs from the start (`useWorkspaceInstanceList`). Every other panel is mounted at its first showing (`PanelSlot`).
 */
const KEEPS_TAB_ROW = (panel: PanelRef): boolean => INSTANCE_PANELS.includes(panel.id) || panel.id === 'phones';
/** The side panels a ferret can use on this machine; the one whose tab is always there only where its plugin runs. */
function useSidePanels(daemon: string, paneless: boolean): readonly PanelRef[] {
  const placed = useSlotPanels(SIDE, daemon);
  const standing = useSlotPanelUsable(daemon, SIDE, STANDING_PANEL.plugin, STANDING_PANEL.id);
  return useMemo(
    () => panelsOf(placed, paneless).filter(panel => standing || !isStandingPanel(panel)),
    [placed, paneless, standing],
  );
}
function useInstanceTabs(panels: readonly PanelRef[], paneless: boolean, phone: boolean) {
  const store = useWorkspaceInstances();
  if (store === null) throw new Error('Workspace instance provider missing');
  const instances = useSyncExternalStore(store.subscribe, store.list);
  const active = useSyncExternalStore(store.subscribe, store.active);
  const available = useMemo(() => phoneTabs(panels, paneless).slice(1), [panels, paneless]);
  const initialized = useRef(false);
  const select = useCallback(
    (key: string): void => {
      const panel = panels.find(candidate => panelKey(candidate) === key);
      if (panel !== undefined && !INSTANCE_PANELS.includes(panel.id)) {
        // A mark somebody put on the tab (`useWorkspaceTabMark`) stays: a press on the tab is no answer to it.
        const status = store.list().find(tab => tab.key === key)?.status;
        store.open({
          key,
          panel: key,
          label: panel.id === 'files' ? 'Browse files' : (available.find(tab => tab.key === key)?.label ?? panel.id),
          ...(status === undefined ? {} : { status }),
        });
      }
      const instance =
        panel !== undefined && INSTANCE_PANELS.includes(panel.id)
          ? store.list().find(tab => tab.panel === key)?.key
          : undefined;
      store.select(instance ?? key);
    },
    [store, panels, available],
  );
  const standing = panels.find(isStandingPanel);
  const standingKey = panelKey(STANDING_PANEL);
  useEffect(() => {
    if (standing === undefined) store.unstand(standingKey);
    else
      store.stand({
        key: standingKey,
        panel: standingKey,
        label: available.find(tab => tab.key === standingKey)?.label ?? standing.id,
      });
  }, [store, standing, standingKey, available]);
  useEffect(() => {
    if (initialized.current || panels.length === 0) return;
    initialized.current = true;
    if (phone || store.active() !== '') return;
    // The tab that is always there is not what the person left open: the column still opens on a terminal, a page or the Console.
    const first = store.list().find(tab => tab.key !== standingKey);
    if (first !== undefined) {
      store.select(first.key);
      return;
    }
    const console = panels.find(panel => panel.id === 'console');
    if (console !== undefined) select(panelKey(console));
    else if (standing !== undefined) select(standingKey);
  }, [phone, store, panels, select, standing, standingKey]);
  // A reveal may arrive before its first list snapshot; keep its owning panel on screen while it reads.
  const shown = instances.find(tab => tab.key === active)?.panel ?? active.split(':', 1)[0] ?? active;
  return { instances, active, shown, select, store };
}

export function FerretWorkspace(props: FerretWorkspaceProps) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different ferret or daemon must get a fresh store
  const store = useMemo(() => new WorkspaceInstances(), [props.daemon, props.subject]);
  return (
    <WorkspaceInstancesProvider store={store}>
      <FerretWorkspaceBody key={`${props.daemon}:${props.subject}`} {...props} />
    </WorkspaceInstancesProvider>
  );
}

const SIDE = 'ferret.side';

/**
 * WHAT "+" ASKS OF A PANEL, shared by the phone's chip row and the wide column's tab row: choosing a choice shows the panel that
 * owns the act (`select`) and, when the act is not just showing it, hands that panel a numbered `PanelIntent`.
 */
function usePanelIntent(select: (key: string) => void) {
  const store = useWorkspaceInstances();
  const [intent, setIntent] = useState<PanelIntent | undefined>(undefined);
  const requests = useRef(0);
  const choose = useCallback(
    (choice: NewTabChoice): void => {
      if (choice.action !== undefined && store !== null) store.select(choice.panel);
      else select(choice.panel);
      if (choice.action === undefined) return;
      requests.current += 1;
      setIntent({ id: store?.nextRequest() ?? requests.current, action: choice.action });
    },
    [select, store],
  );
  /** A panel asked to be shown (`panel-reveal.ts`): the same numbered request, with what it is about. */
  const ask = useCallback(
    (request: Pick<PanelIntent, 'action' | 'target'>): void => {
      requests.current += 1;
      setIntent({ id: store?.nextRequest() ?? requests.current, ...request });
    },
    [store],
  );
  return { intent, choose, ask };
}

export interface FerretWorkspaceProps {
  readonly daemon: string;
  /** The ferret the panels are drawn for. */
  readonly subject: string;
  /** The conversation. */
  readonly chat: ReactNode;
  /** Whether this connection may control the ferret; the panels read it (`useFerretWorkspace`). Defaults to true. */
  readonly canControl?: boolean;
  /**
   * The ferret has no terminal pane (its agent runs as a process on the ACP runner, like dsh): Processes is not offered and the
   * Console tab is the Agent process card, handed `agentProcess` through its props. Absent: a tmux ferret, nothing changes.
   */
  readonly paneless?: boolean;
  /** What the Agent process card says; read by the panel that draws it. */
  readonly agentProcess?: AgentProcessFacts;
}

/** What every side panel is handed besides its subject: the host's numbered request, and the Agent process facts when pane-less. */
const panelProps = (
  intent: PanelIntent | undefined,
  agentProcess: AgentProcessFacts | undefined,
): { readonly props: Readonly<Record<string, unknown>> } | Record<string, never> =>
  intent === undefined && agentProcess === undefined
    ? {}
    : {
        props: {
          ...(intent === undefined ? {} : { intent }),
          ...(agentProcess === undefined ? {} : { agentProcess }),
        },
      };

function FerretWorkspaceBody({
  daemon,
  subject,
  chat,
  canControl = true,
  paneless = false,
  agentProcess,
}: FerretWorkspaceProps) {
  const panels = useSidePanels(daemon, paneless);
  const included = useCallback(
    (panel: PanelRef): boolean => panels.some(candidate => panelKey(candidate) === panelKey(panel)),
    [panels],
  );
  const phone = useLayoutMode() === 'drawer';
  // This device's choice of a rail or a row; the wide column is the only place it applies (a phone is always the row).
  const orientation = useTabOrientation();
  const sideId = sideColumnId(subject);
  const open = useSyncExternalStore(sidePaneOpen.subscribe, sidePaneOpen.get, sidePaneOpen.get);
  // Panels mount the first time the column opens and then stay mounted (a terminal keeps its stream behind a closed column).
  const [mounted, setMounted] = useState(open);
  const [wanted, setWanted] = useState<string | undefined>(undefined);
  // Beside the chat the open column shows ONE panel at a time behind a row of tabs (Console, Terminals, Browser…).
  const rowId = useId();
  const {
    instances,
    active: activeInstance,
    shown: activeTab,
    select: setChosenTab,
    store,
  } = useInstanceTabs(panels, paneless, phone);
  const tabs = [{ key: CHAT_TAB, label: 'Chat' }, ...instances];
  const { intent, choose, ask } = usePanelIntent(setChosenTab);
  // Wide only (this branch is the side-by-side workspace): the column may take the whole row; the chat stays mounted behind it.
  // Only over a side tab: on Chat (clicked, reached with the arrow keys, or left over when the last tab closes) there is nothing to expand.
  const onSideTab = activeInstance !== '' && activeInstance !== CHAT_TAB;
  const expanded = useSideExpand(open && panels.length > 0 && onSideTab);
  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  // A panel asked for while the column is closed opens it, then scrolls to the panel once it is drawn.
  useEffect(() => {
    if (wanted === undefined || !open || !mounted) return;
    revealPanel(panels, wanted);
    setWanted(undefined);
  }, [wanted, open, mounted, panels]);
  const reveal = useCallback(
    (asked: string): void => {
      // A link or a request that still says `helpers` lands on the Pack page.
      const panelId = currentPanelId(asked);
      const panel = panels.find(candidate => candidate.id === panelId);
      if (panel === undefined) return;
      setChosenTab(panelKey(panel));
      sidePaneOpen.set(true);
      setWanted(panelId);
    },
    [panels, setChosenTab],
  );
  const shows = useCallback((panelId: string): boolean => panelPlaced(panels, panelId), [panels]);
  // The header's Options › Info (and any act outside the workspace) asks for a tab by id.
  // The chat is not a panel: asking for it (a panel's "Open chat" / "Reply" for this same ferret) takes the column back to it.
  const showOrChat = useCallback(
    (panelId: string): void => {
      if (panelId === CHAT_TAB) sideExpand.set(false);
      else reveal(panelId);
    },
    [reveal],
  );
  useSidePanelRequests(daemon, subject, showOrChat);
  // The style sheet alone decides when the row turns into a stack (`.fy-ferret-row`), so it is asked, not computed a second time.
  const row = useRef<HTMLDivElement | null>(null);
  const besideChat = useCallback(
    (): boolean => row.current !== null && getComputedStyle(row.current).flexDirection !== 'column',
    [],
  );
  // A panel that asks to be shown (the agent opened a browser page) opens the column on it and hands it the request.
  usePanelReveal({
    daemon,
    subject,
    panels,
    phone: false,
    enabled: !phone || panels.length === 0,
    shown: open ? activeTab : undefined,
    besideChat,
    onShow: useCallback(
      (panel, request) => {
        const own = ownTabOf(panel, request);
        if (own === undefined) reveal(panel.id);
        else {
          store.select(own);
          sidePaneOpen.set(true);
          setWanted(panel.id);
        }
        ask(request);
      },
      [reveal, ask, store],
    ),
  });
  // An address that names a file (`?file=`, from Projects' file finder) opens the closed side column on Files, once.
  const fileWanted = useRef(addressNamesFile(globalThis.location?.search ?? ''));
  useEffect(() => {
    if (!fileWanted.current || (phone && panels.length > 0) || !panelPlaced(panels, 'files')) return;
    fileWanted.current = false;
    reveal('files');
  }, [phone, panels, reveal]);
  if (!phone || panels.length === 0)
    return (
      <FerretWorkspaceActionsProvider
        canControl={canControl}
        daemon={daemon}
        ferret={subject}
        showPanel={reveal}
        shows={shows}
      >
        <div className="fy-ferret-frame flex min-h-0 min-w-0 flex-1">
          <div
            className="fy-ferret-row flex min-h-0 min-w-0 flex-1"
            data-side-expanded={expanded ? '' : undefined}
            ref={row}
          >
            {chat}
            {panels.length === 0 ? null : open ? (
              <ResizeHandle edge="start" label="side panel" panel="ferret-side" />
            ) : null}
            {panels.length > 0 && (mounted || open) ? (
              <aside
                aria-label="Ferret side panel"
                className="fy-ferret-side"
                data-ferret-side=""
                data-tab-orientation={orientation}
                id={sideId}
                style={open ? undefined : { display: 'none' }}
              >
                <SideTabRow
                  active={activeInstance || CHAT_TAB}
                  onClose={key => store.close(key)}
                  onCloseMany={(keys, asked) => store.closeMany(keys, asked)}
                  choices={newTabChoices(panels)}
                  label="Side panel tabs"
                  onChoose={choose}
                  onSelect={setChosenTab}
                  orientation={orientation}
                  rowId={rowId}
                  tabs={tabs}
                  {...(onSideTab ? { expand: { expanded, onToggle: () => sideExpand.set(!expanded) } } : {})}
                />
                {instances.length === 0 ? <EmptyWorkspace /> : null}
                <PanelSlot
                  daemon={daemon}
                  include={included}
                  mountEarly={KEEPS_TAB_ROW}
                  phone={{ active: activeTab, labelledBy: () => phoneChipId(rowId, activeInstance) }}
                  slot={SIDE}
                  subject={subject}
                  {...panelProps(intent, agentProcess)}
                />
              </aside>
            ) : null}
          </div>
        </div>
      </FerretWorkspaceActionsProvider>
    );
  return (
    <PhoneWorkspace
      canControl={canControl}
      chat={chat}
      daemon={daemon}
      paneless={paneless}
      subject={subject}
      {...(agentProcess === undefined ? {} : { agentProcess })}
    />
  );
}

/** A phone's one place has no column. */
const nowhereBeside = (): boolean => false;

function PhoneWorkspace({
  daemon,
  subject,
  chat,
  canControl = true,
  paneless = false,
  agentProcess,
}: FerretWorkspaceProps) {
  const panels = useSidePanels(daemon, paneless);
  const included = useCallback(
    (panel: PanelRef): boolean => panels.some(candidate => panelKey(candidate) === panelKey(panel)),
    [panels],
  );
  const rowId = useId();
  const {
    instances,
    active: activeInstance,
    shown,
    select: setChosen,
    store,
  } = useInstanceTabs(panels, paneless, true);
  const active = shown === '' ? CHAT_TAB : shown;
  const tabs = [{ key: CHAT_TAB, label: 'Chat' }, ...instances];
  const { intent, choose, ask } = usePanelIntent(setChosen);
  const listTabs = useMemo(() => panels.filter(panel => !INSTANCE_PANELS.includes(panel.id)).map(panelKey), [panels]);
  usePhoneTabPlace({ workspace: `${daemon}:${subject}`, shown: active, tabs: listTabs, select: setChosen });

  /** A panel of this ferret asks for another one (`files`): its chip becomes the one on show. */
  const showPanel = useCallback(
    (asked: string): void => {
      // The chat is not a panel: asking for it (a panel's "Go there") chooses the Chat tab, whose box is hidden behind any other.
      if (asked === CHAT_TAB) {
        setChosen(CHAT_TAB);
        return;
      }
      const panelId = currentPanelId(asked);
      const panel = panels.find(candidate => candidate.id === panelId);
      if (panel !== undefined) setChosen(panelKey(panel));
    },
    [panels, setChosen],
  );
  const shows = useCallback((panelId: string): boolean => panelPlaced(panels, panelId), [panels]);
  useSidePanelRequests(daemon, subject, showPanel);
  // A panel that asks to be shown moves to its chip, unless a sign-in card modal is open (`panel-reveal.ts`).
  usePanelReveal({
    daemon,
    subject,
    panels,
    phone: true,
    enabled: true,
    shown: active === CHAT_TAB ? undefined : active,
    besideChat: nowhereBeside,
    onShow: useCallback(
      (panel, request) => {
        const own = ownTabOf(panel, request);
        if (own === undefined) showPanel(panel.id);
        else store.select(own);
        ask(request);
      },
      [showPanel, ask, store],
    ),
  });
  // An address that names a file (`?file=`) lands on the Files chip, once.
  const fileWanted = useRef(addressNamesFile(globalThis.location?.search ?? ''));
  useEffect(() => {
    if (!fileWanted.current || !panelPlaced(panels, 'files')) return;
    fileWanted.current = false;
    showPanel('files');
  }, [panels, showPanel]);

  return (
    <FerretWorkspaceActionsProvider
      canControl={canControl}
      daemon={daemon}
      ferret={subject}
      showPanel={showPanel}
      shows={shows}
    >
      <SideTabRow
        label="Ferret tabs"
        grid
        active={activeInstance === '' ? CHAT_TAB : activeInstance}
        onClose={key => store.close(key)}
        onCloseMany={(keys, asked) => store.closeMany(keys, asked)}
        choices={newTabChoices(panels)}
        onChoose={choose}
        onSelect={setChosen}
        rowId={rowId}
        tabs={tabs}
      />
      {instances.length === 0 ? <EmptyWorkspace /> : null}
      <div className="flex min-h-0 min-w-0 flex-1" data-phone-tab={active} data-phone-workspace="">
        {/* The chat stays mounted behind another tab: its transcript keeps its place and its stream. */}
        <div
          aria-labelledby={phoneChipId(rowId, CHAT_TAB)}
          className="flex min-h-0 min-w-0 flex-1"
          data-phone-chat=""
          role="tabpanel"
          style={active === CHAT_TAB ? undefined : { display: 'none' }}
        >
          {chat}
        </div>
        <PanelSlot
          daemon={daemon}
          include={included}
          mountEarly={KEEPS_TAB_ROW}
          phone={{
            active: active === CHAT_TAB ? undefined : active,
            labelledBy: () => phoneChipId(rowId, activeInstance),
          }}
          slot={SIDE}
          subject={subject}
          {...panelProps(intent, agentProcess)}
        />
      </div>
    </FerretWorkspaceActionsProvider>
  );
}

function EmptyWorkspace() {
  return (
    <p className="m-0 px-3 py-2 text-meta text-muted" data-workspace-empty="" role="status">
      Nothing open. Press + to open a terminal, browser, file or queue.
    </p>
  );
}
