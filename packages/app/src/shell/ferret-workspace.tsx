/**
 * THE FERRET PAGE'S BODY: the chat, and the `ferret.side` panels the layout places beside it.
 *
 * Wide, the page is the chat and the composer, as v4's was: the side column (agenda, queue, tasks, terminals, files…) is
 * CLOSED until the reader opens it from the small toggle in the chat's header bar (`side-pane-toggle.tsx`, so a closed column takes no room at all), and what they chose lasts for the visit
 * (`side-pane-open.ts`). Open, it sits beside the chat (its own scrolling column, `shell.css`). A PHONE has no room beside a chat,
 * and the one host the panels have is the page, so below 768px the page is v4's PhoneWorkspace again: one thing at a time,
 * full width, behind a row of chips (Chat, Console, Processes, Terminals, Browser, Files…) and a "+" that opens New terminal /
 * New browser / Open file (`ferret-workspace-model.ts`). It is the SAME providers: every panel stays mounted in the same
 * `PanelSlot` and only the one on show is drawn, so a terminal keeps its stream while the chat is on screen. "+" asks the
 * panel that owns the act (`PanelIntent`) rather than holding a second list of terminals or pages.
 */

import type { PanelIntent } from '@ferretry/kernel/manifest';
import type { PanelRef } from '../layout/engine.ts';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ResizeHandle } from '../ui/resize-handle.tsx';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';
import { FerretWorkspaceActionsProvider } from './ferret-workspace-actions.tsx';
import {
  addressNamesFile,
  type AgentProcessFacts,
  CHAT_TAB,
  type NewTabChoice,
  newTabChoices,
  panelKey,
  panelPlaced,
  panelsOf,
  phoneTabs,
  revealPanel,
  sideTabOrFirst,
  sideTabs,
  tabOrChat,
} from './ferret-workspace-model.ts';
import { phoneChipId, PhoneTabRow } from './phone-tab-row.tsx';
import { rememberedSideTab, rememberSideTab, SideTabRow } from './side-tab-row.tsx';
import { usePanelReveal } from './panel-reveal.ts';
import { sidePaneOpen } from './side-pane-open.ts';
import { sideColumnId } from './side-pane-toggle.tsx';
import { PanelSlot, useSlotPanels } from './views.tsx';

const SIDE = 'ferret.side';

/**
 * WHAT "+" ASKS OF A PANEL, shared by the phone's chip row and the wide column's tab row: choosing a choice shows the panel that
 * owns the act (`select`) and, when the act is not just showing it, hands that panel a numbered `PanelIntent`.
 */
function usePanelIntent(select: (key: string) => void) {
  const [intent, setIntent] = useState<PanelIntent | undefined>(undefined);
  const requests = useRef(0);
  const choose = useCallback(
    (choice: NewTabChoice): void => {
      select(choice.panel);
      if (choice.action === undefined) return;
      requests.current += 1;
      setIntent({ id: requests.current, action: choice.action });
    },
    [select],
  );
  /** A panel asked to be shown (`panel-reveal.ts`): the same numbered request, with what it is about. */
  const ask = useCallback((request: Pick<PanelIntent, 'action' | 'target'>): void => {
    requests.current += 1;
    setIntent({ id: requests.current, ...request });
  }, []);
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

export function FerretWorkspace({
  daemon,
  subject,
  chat,
  canControl = true,
  paneless = false,
  agentProcess,
}: FerretWorkspaceProps) {
  const placed = useSlotPanels(SIDE);
  const panels = useMemo(() => panelsOf(placed, paneless), [placed, paneless]);
  const included = useCallback(
    (panel: PanelRef): boolean => panels.some(candidate => panelKey(candidate) === panelKey(panel)),
    [panels],
  );
  const phone = useLayoutMode() === 'drawer';
  const sideId = sideColumnId(subject);
  const open = useSyncExternalStore(sidePaneOpen.subscribe, sidePaneOpen.get, sidePaneOpen.get);
  // Panels mount the first time the column opens and then stay mounted (a terminal keeps its stream behind a closed column).
  const [mounted, setMounted] = useState(open);
  const [wanted, setWanted] = useState<string | undefined>(undefined);
  // Beside the chat the open column shows ONE panel at a time behind a row of tabs (Console, Terminals, Browser…).
  const rowId = useId();
  const tabs = useMemo(() => sideTabs(panels, paneless), [panels, paneless]);
  // The column opens on the tab last chosen (for the visit, on any ferret), else the first.
  const [chosenTab, setChosen] = useState<string | undefined>(rememberedSideTab);
  const setChosenTab = useCallback((key: string | undefined): void => {
    if (key !== undefined) rememberSideTab(key);
    setChosen(key);
  }, []);
  const activeTab = sideTabOrFirst(tabs, chosenTab);
  const { intent, choose, ask } = usePanelIntent(setChosenTab);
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
    (panelId: string): void => {
      const panel = panels.find(candidate => candidate.id === panelId);
      if (panel === undefined) return;
      setChosenTab(panelKey(panel));
      sidePaneOpen.set(true);
      setWanted(panelId);
    },
    [panels, setChosenTab],
  );
  const shows = useCallback((panelId: string): boolean => panelPlaced(panels, panelId), [panels]);
  // A panel that asks to be shown (the agent opened a browser page) opens the column on it and hands it the request.
  usePanelReveal({
    daemon,
    subject,
    panels,
    phone: false,
    enabled: !phone || panels.length === 0,
    shown: open ? activeTab : undefined,
    onShow: useCallback(
      (panel, request) => {
        reveal(panel.id);
        ask(request);
      },
      [reveal, ask],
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
          <div className="fy-ferret-row flex min-h-0 min-w-0 flex-1">
            {chat}
            {panels.length === 0 ? null : open ? (
              <ResizeHandle edge="start" label="side panel" panel="ferret-side" />
            ) : null}
            {panels.length > 0 && (mounted || open) ? (
              <aside
                aria-label="Ferret side panel"
                className="fy-ferret-side"
                data-ferret-side=""
                id={sideId}
                style={open ? undefined : { display: 'none' }}
              >
                <SideTabRow
                  active={activeTab}
                  choices={newTabChoices(panels)}
                  label="Side panel tabs"
                  onChoose={choose}
                  onSelect={setChosenTab}
                  rowId={rowId}
                  tabs={tabs}
                />
                <PanelSlot
                  daemon={daemon}
                  include={included}
                  phone={{ active: activeTab, labelledBy: key => phoneChipId(rowId, key) }}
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

function PhoneWorkspace({
  daemon,
  subject,
  chat,
  canControl = true,
  paneless = false,
  agentProcess,
}: FerretWorkspaceProps) {
  const placed = useSlotPanels(SIDE);
  const panels = useMemo(() => panelsOf(placed, paneless), [placed, paneless]);
  const included = useCallback(
    (panel: PanelRef): boolean => panels.some(candidate => panelKey(candidate) === panelKey(panel)),
    [panels],
  );
  const rowId = useId();
  const tabs = useMemo(() => phoneTabs(panels, paneless), [panels, paneless]);
  const [chosen, setChosen] = useState(CHAT_TAB);
  const active = tabOrChat(tabs, chosen);
  const { intent, choose, ask } = usePanelIntent(setChosen);

  /** A panel of this ferret asks for another one (`files`): its chip becomes the one on show. */
  const showPanel = useCallback(
    (panelId: string): void => {
      const panel = panels.find(candidate => candidate.id === panelId);
      if (panel !== undefined) setChosen(panelKey(panel));
    },
    [panels],
  );
  const shows = useCallback((panelId: string): boolean => panelPlaced(panels, panelId), [panels]);
  // A panel that asks to be shown moves to its chip, unless a sign-in card modal is open (`panel-reveal.ts`).
  usePanelReveal({
    daemon,
    subject,
    panels,
    phone: true,
    enabled: true,
    shown: active === CHAT_TAB ? undefined : active,
    onShow: useCallback(
      (panel, request) => {
        showPanel(panel.id);
        ask(request);
      },
      [showPanel, ask],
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
      <PhoneTabRow
        active={active}
        choices={newTabChoices(panels)}
        onChoose={choose}
        onSelect={setChosen}
        rowId={rowId}
        tabs={tabs}
      />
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
          phone={{ active: active === CHAT_TAB ? undefined : active, labelledBy: key => phoneChipId(rowId, key) }}
          slot={SIDE}
          subject={subject}
          {...panelProps(intent, agentProcess)}
        />
      </div>
    </FerretWorkspaceActionsProvider>
  );
}
