/**
 * A PANEL THAT ASKS TO BE SHOWN: the agent opened a page, so the Browser panel should be on screen NOW (owner decision D-6).
 * Two halves, so that nothing depends on a chat being open:
 *
 * - THE LISTENER is the plugin's. It runs app-wide, once per machine (`ShellProvides.background`), hears its own event and
 *   calls {@link announcePanelReveal}. It exists on every page, so a ferret's row gets its dot on the ferrets list as well.
 * - THE WORKSPACE is this file's consumer: a ferret page that is on screen {@link usePanelReveal | registers} for its own
 *   ferret and decides. No workspace takes the announcement, so no plugin writes its own focus grab.
 *
 * What a workspace does with an announcement:
 * - The ferret whose page is on screen: its panel is shown, and handed a `show-page` intent for the page (`show-topic` for a topic, `show-task` for a task, `show-phone` for a phone). Every panel
 *   of the column hears the one request, so each kind of thing has an action of its own: a page's id is never taken for a topic, nor the other way.
 * - Any other ferret, or no workspace at all: nothing moves; that ferret is marked (`usePanelRevealMark`, the dot on its row).
 * - A PHONE with a sign-in card modal open: nothing moves either, the ferret is marked. A card the owner is typing a code into
 *   must never be replaced by a page. The modal says it is open with the attribute {@link CARD_MODAL_ATTRIBUTE}="open" on the
 *   document element (set while it is up, removed when it closes); this file reads that at the moment a page opens and nothing
 *   else about the modal, so it imports no vault code.
 */

import type { PanelIntent } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { PanelRef } from '../layout/engine.ts';
import { useOptionalRouter } from '../router/router.tsx';
import { daemonHomeHref } from '../router/routes.ts';
import { usePluginOff } from './app-hooks.ts';
import { isStandingPanel, panelKey, STANDING_PANEL } from './ferret-workspace-model.ts';
import { usePageCovered } from './overlay-layers.tsx';

/** A tiny observable, shaped for `useSyncExternalStore`. */
class Signal<T> {
  readonly #listeners = new Set<() => void>();
  #value: T;
  constructor(initial: T) {
    this.#value = initial;
  }
  readonly get = (): T => this.#value;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  set(value: T): void {
    if (Object.is(value, this.#value)) return;
    this.#value = value;
    for (const listener of [...this.#listeners]) listener();
  }
}

/** Set on the document element by the sign-in card modal while it is open (the vault owns the modal; this is its whole contract). */
export const CARD_MODAL_ATTRIBUTE = 'data-fy-input-modal';

/** Whether a sign-in card modal is open on this device right now. */
const cardModalOpen = (): boolean => globalThis.document?.documentElement.getAttribute(CARD_MODAL_ATTRIBUTE) === 'open';

/** What a reveal does. Pure: the deciding rule, with every input named. */
export function revealDecision(input: {
  readonly ferret: string;
  readonly subject: string;
  readonly phone: boolean;
  readonly modalOpen: boolean;
}): 'show' | 'mark' {
  if (input.ferret !== input.subject) return 'mark';
  return input.phone && input.modalOpen ? 'mark' : 'show';
}

const unseen = new Signal<ReadonlySet<string>>(new Set());
const unseenKey = (daemon: string, ferret: string, panel: string): string => `${daemon}\u0000${ferret}\u0000${panel}`;

function markUnseen(daemon: string, ferret: string, panel: string): void {
  unseen.set(new Set([...unseen.get(), unseenKey(daemon, ferret, panel)]));
}
function clearUnseen(daemon: string, ferret: string, panel: string): void {
  const key = unseenKey(daemon, ferret, panel);
  if (!unseen.get().has(key)) return;
  const next = new Set(unseen.get());
  next.delete(key);
  unseen.set(next);
}

/** Whether something this ferret's panels asked to show has not been seen yet (the dot on its row). */
export function usePanelRevealMark(daemon: string, ferret: string): boolean {
  const prefix = `${daemon}\u0000${ferret}\u0000`;
  const read = (): boolean => [...unseen.get()].some(key => key.startsWith(prefix));
  return useSyncExternalStore(unseen.subscribe, read, read);
}

/** What a plugin's listener announces: on this machine, this ferret's panel (`browsers.browser`) wants to be shown, for this page. */
export interface PanelRevealEvent {
  readonly daemon: string;
  readonly ferret: string;
  /** The panel key (`plugin.id`). */
  readonly panel: string;
  /** What it is about, when it is about one thing (the page id). */
  readonly page?: string;
  /** What the panel is asked to do with it; `show-page` when not said. */
  readonly action?: 'show-page' | 'show-topic' | 'show-phone';
}

/** What a workspace is asked: an announcement, or a task, a loop, a pull request, a CI run or an issue pressed anywhere beside it (whichever ferret's chat is on screen takes that one). */
type PanelAsk = PanelRevealEvent | PressedAsk;
type PressedAsk = Omit<PanelRevealEvent, 'ferret' | 'action'> & { readonly action: (typeof PRESSED)[number] };
/** What a `show-topic` and a `show-task` ask for: the thing, and the page of it when one is named (`A12/plan`, `F12/spec`; an id holds no slash). */
const onPage = (id: string, page: string | undefined): string => (page === undefined ? id : `${id}/${page}`);

/** The things a person presses anywhere beside a chat, each a tab of its own there and a page of its own where no chat is on screen. */
const PRESSED = ['show-task', 'show-pull', 'show-loop'] as const;
const isPressed = (event: PanelAsk): event is PressedAsk => PRESSED.some(action => action === event.action);

/** The workspaces on screen. A sink answers whether it took the announcement. */
const sinks = new Set<(event: PanelAsk) => boolean>();

/**
 * A plugin's listener says a panel wants to be shown. The ferret's own workspace, when one is on screen, shows it (or marks
 * the ferret); with none, the ferret is marked, so the dot is there on pages that have no chat.
 */
export function announcePanelReveal(event: PanelRevealEvent): void {
  if (!offered(event)) markUnseen(event.daemon, event.ferret, event.panel);
}

const offered = (event: PanelAsk): boolean => {
  let taken = false;
  for (const sink of [...sinks]) if (sink(event)) taken = true;
  return taken;
};

/**
 * The person pressed a topic's name in this ferret's chat: its Topic tab shows that topic, and the chat (or the item laid over it) stays. `false`
 * where no such tab can be shown now (no page of that ferret on screen, an item over its chat with no column beside it, or Topics is switched off): the caller
 * then goes to the topic's own address.
 */
export const showTopicHere = (at: {
  readonly daemon: string;
  readonly ferret: string;
  readonly topic: string;
  /** The topic's own page to open it on (`plan`); absent: its Now. */
  readonly page?: string | undefined;
}): boolean =>
  offered({
    daemon: at.daemon,
    ferret: at.ferret,
    panel: panelKey(STANDING_PANEL),
    page: onPage(at.topic, at.page),
    action: 'show-topic',
  });

/** The panel a task opens in, as a tab of its own: a ferret's tasks (Board's). */
const TASKS_PANEL = { plugin: 'board', id: 'cards-of-ferret' } as const;

/**
 * The person pressed a task: it opens as a tab of the side column beside the chat on screen, whichever ferret's chat that is, and the chat (or
 * the item laid over it) stays. `false` where there is no such column: a phone, a page that is no chat, an item over a chat whose
 * column stands below it, Board switched off. The caller then goes
 * to {@link taskPageAddress}. `tab`: the tab of the task it opens on (`spec`); absent, or not there: the task's own choice.
 */
export const showTaskHere = (at: {
  readonly daemon: string;
  readonly task: string;
  readonly tab?: string | undefined;
}): boolean =>
  offered({ daemon: at.daemon, panel: panelKey(TASKS_PANEL), page: onPage(at.task, at.tab), action: 'show-task' });

/** The panel a pull request, a CI run and an issue open in, each as a tab of its own: the project beside the chat (PRs & CI's). */
const PROJECT_PANEL = { plugin: 'pulls', id: 'project-side' } as const;

/** The person pressed a pull request, a CI run or an issue: the same as {@link showTaskHere}. `target` is the panel's own name for it. */
export const showPullHere = (at: { readonly daemon: string; readonly target: string }): boolean =>
  offered({ daemon: at.daemon, panel: panelKey(PROJECT_PANEL), page: at.target, action: 'show-pull' });

/** The panel a loop opens in, as a tab of its own: the loops of the machine (Loops'). */
const LOOPS_PANEL = { plugin: 'rounds', id: 'loops' } as const;

/** The person pressed a loop: the same as {@link showTaskHere}. */
export const showLoopHere = (at: { readonly daemon: string; readonly loop: string }): boolean =>
  offered({ daemon: at.daemon, panel: panelKey(LOOPS_PANEL), page: at.loop, action: 'show-loop' });

/** A task's page of its own. */
export const taskPageAddress = (daemon: string, task: string, tab?: string): string =>
  `${daemonHomeHref(daemon)}/task/${encodeURIComponent(task)}${tabQuery('?', tab)}`;

/** Where a task is, for a wide page that is not a chat (the Board): the chat of its ferret with the task open beside it. */
export const taskBesideAddress = (at: {
  readonly daemon: string;
  readonly ferret: string;
  readonly task: string;
  /** The tab of the task it opens on (`spec`); absent: the task's own choice. */
  readonly tab?: string | undefined;
}): string =>
  `${daemonHomeHref(at.daemon)}/ferrets/${encodeURIComponent(at.ferret)}/chat?task=${encodeURIComponent(at.task)}${tabQuery('&', at.tab)}`;

const tabQuery = (sign: '&' | '?', tab: string | undefined): string =>
  tab === undefined ? '' : `${sign}tab=${encodeURIComponent(tab)}`;

/** What an address asks for beside a ferret's chat: `?task=F12`, with `&tab=spec` that tab of it. */
const taskOfAddress = (search: string): { readonly task: string; readonly tab?: string } | undefined => {
  const asked = new URLSearchParams(search);
  const task = asked.get('task') ?? '';
  const tab = asked.get('tab') ?? '';
  if (!/^[BFIC][0-9]{1,9}$/u.test(task)) return undefined;
  return /^[a-z][a-z0-9-]{0,39}$/u.test(tab) ? { task, tab } : { task };
};

/** What an address asks for beside a ferret's chat: `?topic=A12`, with `&page=plan` that page of it. */
const topicOfAddress = (search: string): { readonly topic: string; readonly page?: string } | undefined => {
  const asked = new URLSearchParams(search);
  const topic = asked.get('topic') ?? '';
  const page = asked.get('page') ?? '';
  if (!/^A[1-9]\d{0,14}$/u.test(topic)) return undefined;
  return /^[a-z0-9-]{1,40}$/u.test(page) ? { topic, page } : { topic };
};

/**
 * Where a topic is, for a page that is not its ferret's chat: that chat with the topic open beside it. A topic with no ferret has the page of
 * its own (`/topic/A12`), which every old link still opens.
 */
export const topicAddress = (at: {
  readonly daemon: string;
  readonly ferret: string | undefined;
  readonly topic: string;
  /** The topic's own page to open it on (`plan`); absent: its Now. */
  readonly page?: string | undefined;
}): string =>
  at.ferret === undefined
    ? ownTopicPage(at.daemon, at.topic, at.page)
    : `${daemonHomeHref(at.daemon)}/ferrets/${encodeURIComponent(at.ferret)}/chat?topic=${encodeURIComponent(at.topic)}${at.page === undefined ? '' : `&page=${encodeURIComponent(at.page)}`}`;

/** The page of its own keeps a page of the topic as `?tab=page:plan`, as it always did. */
const ownTopicPage = (daemon: string, topic: string, page?: string): string =>
  `${daemonHomeHref(daemon)}/topic/${encodeURIComponent(topic)}${page === undefined ? '' : `?tab=page:${encodeURIComponent(page)}`}`;

/**
 * The navigation whose `?topic=` was last acted on (its history entry): a workspace that is drawn again on the same entry (a phone turned
 * on its side) must not take the reader back to a tab they left. A new visit, Back and Forward are other entries.
 */
let topicShownFor: string | undefined;
/** The same for `?task=`. */
let taskShownFor: string | undefined;

export interface PanelRevealOptions {
  readonly daemon: string;
  /** The ferret whose page this workspace is. */
  readonly subject: string;
  readonly panels: readonly PanelRef[];
  readonly phone: boolean;
  /** Counts only while this workspace is the one drawing the panels (the wide page, or the phone's, never both). */
  readonly enabled: boolean;
  /** The panel key (`browsers.browser`) now on screen, or undefined: seeing it clears its mark. */
  readonly shown: string | undefined;
  /** Whether the panels stand in a column BESIDE the chat now: not on a phone, nor where a narrow window puts them below it. */
  readonly besideChat: () => boolean;
  /** Brings the panel on screen and hands it the intent. */
  readonly onShow: (panel: PanelRef, intent: Pick<PanelIntent, 'action' | 'target'>) => void;
}

/** What {@link PanelRevealOptions.onShow} does with its request: a request about ONE thing shows that thing's own tab, not the panel's list. */
export const ownTabOf = (
  panel: PanelRef,
  { action, target }: Pick<PanelIntent, 'action' | 'target'>,
): string | undefined =>
  target === undefined || isStandingPanel(panel)
    ? undefined
    : // The spec of a task is a tab INSIDE the task's own (`F12/spec`): the task has one tab here, whatever of it was asked for.
      `${panelKey(panel)}:${action === 'show-task' ? target.split('/')[0] : target}`;

/** Takes the announcements for this workspace's ferret and acts on them. */
export function usePanelReveal({
  daemon,
  subject,
  panels,
  phone,
  enabled,
  shown,
  besideChat,
  onShow,
}: PanelRevealOptions): void {
  const covered = usePageCovered();
  useEffect(() => {
    if (!enabled) return undefined;
    const sink = (event: PanelAsk): boolean => {
      if (event.daemon !== daemon) return false;
      const panel = panels.find(candidate => panelKey(candidate) === event.panel);
      // Pressed in an item laid over this chat: with no column beside it the thing would open out of sight, under the item.
      if (covered && !besideChat() && (isPressed(event) || event.action === 'show-topic')) return false;
      if (isPressed(event)) {
        // A phone has no column beside the chat: the thing is a page of its own there.
        if (panel === undefined || phone) return false;
        onShow(panel, { action: event.action, target: event.page });
        return true;
      }
      if (event.ferret !== subject || panel === undefined) return false;
      if (revealDecision({ ferret: event.ferret, subject, phone, modalOpen: cardModalOpen() }) === 'mark') {
        markUnseen(daemon, event.ferret, event.panel);
        return true;
      }
      clearUnseen(daemon, event.ferret, event.panel);
      onShow(panel, {
        action: event.action ?? 'show-page',
        ...(event.page === undefined ? {} : { target: event.page }),
      });
      return true;
    };
    sinks.add(sink);
    return () => {
      sinks.delete(sink);
    };
  }, [enabled, daemon, subject, phone, covered, panels, besideChat, onShow]);
  // An address that names a topic opens it beside this chat, once for each visit of the address.
  const router = useOptionalRouter();
  const entry = router?.entryKey ?? '';
  const topicsOff = usePluginOff(daemon, STANDING_PANEL.plugin);
  const act = useRef(onShow);
  act.current = onShow;
  const go = useRef(router?.navigate);
  go.current = router?.navigate;
  useEffect(() => {
    const asked = topicOfAddress(globalThis.location?.search ?? '');
    if (!enabled || asked === undefined) return;
    const target = onPage(asked.topic, asked.page);
    const visit = `${entry}\n${subject}\n${target}`;
    if (topicShownFor === visit) return;
    const panel = panels.find(isStandingPanel);
    if (panel !== undefined) act.current(panel, { action: 'show-topic', target });
    // Topics are switched off here: the topic's own page says so, a chat with nothing beside it would not.
    else if (topicsOff) go.current?.(ownTopicPage(daemon, asked.topic, asked.page), { replace: true });
    else return;
    topicShownFor = visit;
  }, [enabled, entry, daemon, subject, panels, topicsOff]);
  // An address that names a task opens it beside this chat, once for each visit; where it cannot stand beside a chat it is the task's own page.
  const boardOff = usePluginOff(daemon, TASKS_PANEL.plugin);
  useEffect(() => {
    const asked = taskOfAddress(globalThis.location?.search ?? '');
    if (!enabled || asked === undefined) return;
    const { task, tab } = asked;
    const visit = `${entry}\n${subject}\n${task}`;
    if (taskShownFor === visit) return;
    const panel = panels.find(candidate => panelKey(candidate) === panelKey(TASKS_PANEL));
    if (phone || boardOff) go.current?.(taskPageAddress(daemon, task, tab), { replace: true });
    else if (panel !== undefined) act.current(panel, { action: 'show-task', target: onPage(task, tab) });
    else return;
    taskShownFor = visit;
  }, [enabled, entry, daemon, subject, panels, phone, boardOff]);
  useEffect(() => {
    if (shown !== undefined) clearUnseen(daemon, subject, shown);
  }, [daemon, subject, shown]);
}
