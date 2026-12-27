import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore, storedOverrides } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { newTabChoices } from '../../../src/shell/ferret-workspace-model.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * A SIDE PANEL THAT IS NOT ON SHOW ASKS THE DAEMON NOTHING.
 *
 * At phone width the ferret page mounts EVERY panel of its side column, hidden, and shows one at a time (`ferret-workspace.tsx`,
 * `PhoneWorkspace`; the stylesheet's `display: none`, `shell.css`). A hidden panel that reads anything is paid for by every phone with a
 * chat open — over the relay, every few seconds — and a hidden Console that asks for the ferret's live screen is taken for a person who
 * has the Console open, so the Warden thinks someone is there and keeps its hands off (the lease). The rule here is the strict one: no
 * request, no event stream and no socket from a panel that is not shown, the first read at mount included.
 *
 * THE PANELS ARE THE REGISTRY'S, NEVER A LIST TYPED HERE: every panel the generated surfaces place in `ferret.side` is mounted — the app
 * as it is built, over a scripted machine — and a panel added tomorrow is covered by itself. Each panel is mounted ALONE (the layout's own
 * device override names it), so a red line names the panel and its request; what the chat page asks by itself is measured with NO panel
 * and taken off every line.
 *
 * WHAT "HIDDEN" IS HERE. The stylesheet is not loaded in a test, so the shell's own rule is stated once, from `shell.css`
 * (`cssShown`): at phone width the side slot is `display: none` until a panel is on show (`data-phone-active`), and then only the panel
 * marked `data-phone-shown` is drawn. The two ways a panel can ask a browser whether it is drawn answer by that rule: `checkVisibility()`
 * and an `IntersectionObserver` (as Files does it, `useOnScreen`). A panel that never asks the browser is a panel that asks.
 *
 * TWO LISTS. A panel that KEEPS asking (more than one request of one kind in 30 s of page time) is red with no way out. A panel that
 * asks ONCE (its first read at mount) is red too, unless it is on `ASKS_ONCE_FOR_NOW` with the reason it still does; an entry that
 * stops being true fails, so the list only shrinks, and a NEW panel is never on it.
 */

const FERRET = 'zoe';
const DAEMON = 'ws';
const SIDE = 'ferret.side';
/** Page time the page is left to idle, hidden. */
const IDLE_MS = 30_000;

/** The registry's own `ferret.side` panels: `<plugin>.<id>`, in the order the manifests place them. */
const registryPanels = (): readonly { readonly key: string; readonly plugin: string; readonly id: string }[] =>
  generated.surfaces.flatMap(entry =>
    ((entry.manifest.ui?.panels ?? []) as readonly { readonly id: string; readonly slot: string }[])
      .filter(panel => panel.slot === SIDE)
      .map(panel => ({ key: `${entry.id}.${panel.id}`, plugin: entry.id, id: panel.id })),
  );

/**
 * THE PANELS THE SHELL MOUNTS BEFORE ANYBODY OPENS THEM: their own reads make the tab row (the open terminals, browser pages and phones are
 * tabs from the start). Every other panel is mounted at its first showing and not before. A NEW panel is never added here.
 */
const MOUNTED_FROM_THE_START: ReadonlySet<string> = new Set([
  'terminals.terminals',
  'browsers.browser',
  'devices.phones',
]);

/** What the + menu calls a panel: the shell's own choice for it, never a label typed here. */
const menuLabelOf = (key: string): string | undefined =>
  newTabChoices(
    registryPanels().map((panel, order) => ({ plugin: panel.plugin, id: panel.id, order })) as unknown as Parameters<
      typeof newTabChoices
    >[0],
  ).find(choice => choice.panel === key && choice.action === undefined)?.label;

/** Panels that KEEP asking while hidden and are not cured yet: `<plugin>.<id>` → why. Only ever shrinks; never add a new panel here. */
const KEEPS_ASKING_FOR_NOW: Readonly<Record<string, string>> = {
  'terminals.terminals':
    'its list is the tab row of the open terminals; it is read on its own timer, not yet only while shown',
  'browsers.browser':
    'its page list is the tab row of the open pages; it is read on its own timers, not yet only while shown',
  'devices.phones': 'its list is the tab row of the open phones; it is read on its own timer, not yet only while shown',
};

/**
 * Panels that still ask after they have been shown and hidden again (a shown panel stays mounted, as a terminal keeps its stream):
 * `<plugin>.<id>` → why. Only ever shrinks; never add a new panel here.
 */
const KEEPS_ASKING_AFTER_HIDE_FOR_NOW: Readonly<Record<string, string>> = {
  'terminals.processes': 'its job and process lists are read on their own timers whether or not it is on show',
  'conversation.queue': 'the queue is read on its own timer whether or not it is on show',
  'usage.usage': 'the usage store polls on its own timer whether or not the panel is on show',
  'usage.context': 'the context read is polled by its hook whether or not the panel is on show',
  'usage.time': 'the time read is polled by its hook whether or not the panel is on show',
  'usage.insights': 'the insights read is repeated whether or not the panel is on show',
  'board.cards-of-ferret': 'the board store re-reads its view whether or not the panel is on show',
};

/** Panels that ask ONCE while hidden and are not cured yet: `<plugin>.<id>` → why. Only ever shrinks; never add a new panel here. */
const ASKS_ONCE_FOR_NOW: Readonly<Record<string, string>> = {};

/** Panels that hold an event stream or a socket open while hidden, named and not cured yet: `<plugin>.<id>` → why. */
const LISTENS_WHILE_HIDDEN_FOR_NOW: Readonly<Record<string, string>> = {};

/**
 * Whether an element is drawn at PHONE width, by the shell's own stylesheet (`shell.css`, "On a phone the pane is not drawn BESIDE
 * the chat"): the side slot is hidden until a panel is on show, and then only the marked panel is drawn. Anything outside the side column
 * is drawn.
 */
const cssShown = (element: Element): boolean => {
  const slot = element.closest(`[data-slot='${SIDE}']`);
  if (slot === null) return true;
  if (!slot.hasAttribute('data-phone-active')) return false;
  return element.closest('.fy-panel')?.hasAttribute('data-phone-shown') === true;
};

/** An observer that answers what the stylesheet would, and again whenever the test says the page changed (`refresh`). */
class CssObserver {
  static readonly live = new Set<CssObserver>();
  static refresh(): void {
    for (const observer of CssObserver.live) observer.report();
  }
  readonly #targets = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) {
    CssObserver.live.add(this);
  }
  observe(target: Element): void {
    this.#targets.add(target);
    queueMicrotask(() => this.report());
  }
  unobserve(target: Element): void {
    this.#targets.delete(target);
  }
  disconnect(): void {
    this.#targets.clear();
    CssObserver.live.delete(this);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  report(): void {
    const entries = [...this.#targets].map(
      target =>
        ({
          target,
          isIntersecting: cssShown(target),
          intersectionRatio: cssShown(target) ? 1 : 0,
        }) as IntersectionObserverEntry,
    );
    if (entries.length > 0) this.callback(entries, this as unknown as IntersectionObserver);
  }
}

const realObserver = globalThis.IntersectionObserver;
const checkVisibilityOf = Object.getOwnPropertyDescriptor(Element.prototype, 'checkVisibility');
const installBrowserRule = (): void => {
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = CssObserver;
  Object.defineProperty(Element.prototype, 'checkVisibility', {
    configurable: true,
    writable: true,
    value(this: Element) {
      return cssShown(this);
    },
  });
};
const removeBrowserRule = (): void => {
  (globalThis as { IntersectionObserver: unknown }).IntersectionObserver = realObserver;
  if (checkVisibilityOf === undefined) delete (Element.prototype as { checkVisibility?: unknown }).checkVisibility;
  else Object.defineProperty(Element.prototype, 'checkVisibility', checkVisibilityOf);
  CssObserver.live.clear();
};

/** happy-dom's own viewport switch: assigning `window.innerWidth` leaves an own property that shadows it for every later file in the process. */
const setViewport = (width: number, height: number): void =>
  (window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport(
    {
      width,
      height,
    },
  );
const WIDE = { width: window.innerWidth, height: window.innerHeight };
/** A phone: the layout mode (`use-layout-mode.ts`) reads the window's width, the shell's own phone flag reads the media query. */
const PHONE = { width: 390, height: 844 };

const phone: ShellWindow = {
  matchMedia: (query: string) => ({
    matches: query === '(max-width: 767px)',
    addEventListener: () => {},
    removeEventListener: () => {},
  }),
  document: { documentElement: document.documentElement },
};

const AT = '2026-11-18T09:00:00.000Z';
const summary = {
  id: FERRET,
  name: FERRET,
  role: 'lead',
  harness: 'claude-code',
  runtime: 'main',
  runner: 'tmux',
  folder: '/work/project',
  state: 'idle',
  createdAt: AT,
  stateAt: AT,
  title: 'Fixture running',
};
const grants = {
  capabilities: ['fleet', 'terminal', 'browser', 'filesystem', 'warden', 'pairing', 'secrets'].map(capability => ({
    capability,
    use: true,
    configure: true,
    granted: { use: true, configure: true },
    useRefusal: 'granted',
    configureRefusal: 'granted',
    mayGrant: false,
    origin: 'default',
  })),
  governed: true,
  hostLocal: false,
  steppedUp: false,
};
const processes = { sessionId: FERRET, observedAt: AT, available: true, processes: [] };

/** The scripted machine: what the ferret page and its panels read, made up. Anything else answers "ok" and is counted all the same. */
const answer = (request: TransportRequest) => {
  const path = request.path.split('?')[0] ?? request.path;
  if (path === '/v1/plugins') return json(inventoryOf(generated.surfaces));
  if (path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
  if (path === '/v1/grants') return json(grants);
  if (path === '/v1/warden/verdicts') return json([]);
  if (path === `/v1/ferrets/${FERRET}`) return json(summary);
  if (path === '/v1/ferrets') return json([summary]);
  if (path === '/v1/agenda/asks') return json({ v: 1, entity: 'ask', rows: [], next: null, version: 1, indexedAt: AT });
  if (path === `/v1/ferrets/${FERRET}/snapshot`) return json('Fake Agent v0.0.0\n> waiting');
  if (path === `/v1/ferrets/${FERRET}/processes`) return json(processes);
  if (path === `/v1/ferrets/${FERRET}/terminals`)
    return json({
      sessionId: FERRET,
      terminals: [],
      limits: { perSession: 4, global: 12, runningGlobal: 0, idleTimeoutSeconds: 1800, scrollbackLines: 5000 },
    });
  if (path === `/v1/ferrets/${FERRET}/fs/changes`) return json({ repo: true, branch: 'main', changes: [] });
  if (path === `/v1/ferrets/${FERRET}/fs`)
    return json({ root: '/work/project', path: '', entries: [{ name: 'main.ts', type: 'file', size: 25 }] });
  return json({ ok: true });
};

/** What one run saw: every request (`METHOD path`, query off: a query carries cursors and times that differ run to run), every socket path, and how many event streams were opened. */
interface Seen {
  readonly requests: readonly string[];
  readonly sockets: readonly string[];
  readonly eventStreams: number;
  /** The panel's own box (`data-panel`) is in the page, and drew something into it. */
  readonly drawn: (panel: string) => boolean;
  readonly container: HTMLElement;
  readonly view: Awaited<ReturnType<typeof mount>>;
  readonly clock: ReturnType<typeof installManualClock>;
}

/** Lets the page's own turns run while its clock moves, so a sealed read and a timer both get their chance. */
const turns = async (clock: Seen['clock'], ms: number, step = 100): Promise<void> => {
  for (let at = 0; at < ms; at += step) {
    clock.advance(step);
    await interact(() => new Promise<void>(resolve => setImmediate(resolve)));
  }
};

/** Opens the ferret's chat at phone width with exactly `panels` listed in its side column, and lets the page settle for a second. */
const open = async (panels: readonly string[]): Promise<Seen> => {
  const clock = installManualClock();
  setViewport(PHONE.width, PHONE.height);
  installBrowserRule();
  const transport = new FakeTransport(answer);
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: DAEMON, machine: 'workshop-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces: generated.surfaces,
    daemons,
    connect: async () => transport,
  });
  writeRecord(storage, APP_STORAGE.layout, storedOverrides({ panels: { [SIDE]: [...panels] } }));
  window.history.replaceState({}, '', `/d/${DAEMON}/ferrets/${FERRET}/chat`);
  const view = await mount(
    <App
      browser={phone}
      layouts={new DeviceLayoutStore(storage)}
      runtime={runtime}
      scroll={new ScrollMemory(null)}
      themes={new ThemePreferenceStore(storage)}
    />,
  );
  const seen = (): Seen => ({
    get requests() {
      return transport.requests.map(request => `${request.method} ${request.path.split('?')[0]}`);
    },
    get sockets() {
      return transport.sockets.map(socket => socket.path.split('?')[0] ?? socket.path);
    },
    get eventStreams() {
      return transport.eventStreams;
    },
    drawn: (panel: string) => (view.container.querySelector(`[data-panel="${panel}"]`)?.childNodes.length ?? 0) > 0,
    container: view.container,
    view,
    clock,
  });
  await turns(clock, 1_000);
  CssObserver.refresh();
  return seen();
};

const close = async (seen: Seen): Promise<void> => {
  await seen.view.unmount();
  seen.clock.restore();
  removeBrowserRule();
  setViewport(WIDE.width, WIDE.height);
  window.history.replaceState({}, '', '/');
};

const count = (lines: readonly string[]): Map<string, number> => {
  const counted = new Map<string, number>();
  for (const line of lines) counted.set(line, (counted.get(line) ?? 0) + 1);
  return counted;
};

/** What `lines` hold beyond `baseline`, line by line (a line the chat itself asks twice is taken off twice). */
const beyond = (lines: readonly string[], baseline: readonly string[]): Map<string, number> => {
  const base = count(baseline);
  const extra = new Map<string, number>();
  for (const [line, times] of count(lines)) {
    const over = times - (base.get(line) ?? 0);
    if (over > 0) extra.set(line, over);
  }
  return extra;
};

/** One run: the panels listed, the page idles `IDLE_MS` on the chat with none of them on show; what it asked. */
const idle = async (panels: readonly string[], keys: readonly string[] = []) => {
  const seen = await open(panels);
  try {
    await turns(seen.clock, IDLE_MS);
    return {
      requests: [...seen.requests],
      sockets: [...seen.sockets],
      eventStreams: seen.eventStreams,
      drawn: keys.filter(key => seen.drawn(key)),
    };
  } finally {
    await close(seen);
  }
};

type Ran = Awaited<ReturnType<typeof idle>>;

/** Every panel of the registry, mounted alone and left idle once; the rows below read these runs. */
const ran = new Map<string, Ran>();
/**
 * WHAT THE CHAT PAGE ASKS BY ITSELF, at phone width with a side column: the lines MOST runs have, each up to the MOST any run asked it. A
 * page with no column at all is another page (it does not mount the phone workspace) and asks other things, so it is no baseline. A panel's
 * own asks are what its run holds beyond this.
 *
 * WHY THE MOST AND NOT THE LEAST: how often the chat asks one of its own lines in a window depends on when each answer lands, and under a
 * loaded machine that differs from run to run (18 against 2 times in 30 s of the same line). With the LEAST as the baseline, ONE quiet
 * run lowered it for every panel and many rows turned red at once, for the chat's own asks. A line only A FEW runs have is a panel's, and
 * counts in full; so does a panel that asks one more line of its own, however seldom (see the rows on this baseline below).
 */
const common = (runs: readonly (readonly string[])[]): string[] => {
  const counted = runs.map(count);
  const most = new Map<string, number>();
  for (const line of new Set(runs.flat())) {
    const having = counted.filter(run => run.has(line));
    // The chat's line when MOST runs have it: one anomalously quiet run that never asked it must not turn it into a panel's line for the rest.
    if (having.length * 2 > counted.length) most.set(line, Math.max(...having.map(run => run.get(line) ?? 0)));
  }
  return [...most].flatMap(([line, times]) => Array.from({ length: times }, () => line));
};

/**
 * Whether a panel's run holds a stream or a socket beyond what the chat holds, CONFIRMED by a second, fresh run of the same panel: a panel
 * that really holds one holds it every time, while the chat's own stream (a reconnect, a late chunk) lands in one run and not the next, and
 * the baseline is the LEAST over all runs. Only a hold that shows twice is the panel's.
 */
const holdsBeyondChat = async (panel: { readonly id: string; readonly key: string }, first: Ran) => {
  const over = (run: Ran) => ({
    sockets: [...beyond(run.sockets, chatSockets).keys()],
    streams: run.eventStreams - chatStreams,
  });
  const once = over(first);
  if (once.sockets.length === 0 && once.streams <= 0) return once;
  const again = over(await idle([panel.id], [panel.key]));
  return {
    sockets: once.sockets.filter(socket => again.sockets.includes(socket)),
    streams: Math.min(once.streams, again.streams),
  };
};
const controlsOf = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('button, [role="tab"], [role="menuitem"], [role="option"]'),
];
const controlName = (element: HTMLElement): string =>
  [element.textContent?.trim(), element.getAttribute('aria-label'), element.getAttribute('title')]
    .filter(part => part !== undefined && part !== null && part !== '')
    .join(' / ');
/** Presses the control a person would: found by its words, and said plainly when the page has no such thing. */
const press = async (pattern: RegExp, what: string, role?: string): Promise<void> => {
  const found = controlsOf().find(
    element => pattern.test(controlName(element)) && (role === undefined || element.getAttribute('role') === role),
  );
  if (found === undefined)
    throw new Error(
      `no ${what}; the page has: ${controlsOf()
        .map(element => `"${controlName(element)}"`)
        .join(' | ')}`,
    );
  await interact(() => found.click());
};

/** One run: the panel is opened from the + menu, then the chat is shown again; what the page asks in the next `IDLE_MS`. */
const hiddenAgain = async (panel: { readonly id: string; readonly key: string }): Promise<readonly string[]> => {
  const label = menuLabelOf(panel.key);
  if (label === undefined) throw new Error(`the + menu has no choice for ${panel.key}`);
  const seen = await open([panel.id]);
  try {
    await press(/^New tab\b/u, 'New tab chip');
    await press(
      new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u'),
      `+ menu choice "${label}"`,
      'menuitem',
    );
    // A panel is mounted at its first showing, and its half may still be loading: wait for it.
    const shownNow = (): string[] =>
      [...seen.container.querySelectorAll('[data-panel][data-phone-shown]')].map(
        node => node.getAttribute('data-panel') ?? '',
      );
    for (let turn = 0; turn < 400 && !shownNow().includes(panel.key); turn += 1) {
      // Inside `interact`: a half that arrives outside it makes React arm a REAL 100 ms timer (it holds back a late panel), and on a
      // slow machine that came due in here, as a real wait of the first test.
      await interact(() => Bun.sleep(5));
      await turns(seen.clock, 100);
    }
    CssObserver.refresh();
    await turns(seen.clock, 1_000);
    const onShow = shownNow();
    if (!onShow.includes(panel.key))
      throw new Error(
        `${panel.key} was not on show after "${label}" was chosen; on show: [${onShow.join(', ')}]; phone tab: ${seen.container.querySelector('[data-phone-tab]')?.getAttribute('data-phone-tab')}; slot active: ${seen.container.querySelector('[data-slot="ferret.side"]')?.getAttribute('data-phone-active')}; boxes: ${[...seen.container.querySelectorAll('[data-panel]')].map(node => node.getAttribute('data-panel')).join(', ')}; chips: ${[...seen.container.querySelectorAll('[data-phone-chip]')].map(node => node.getAttribute('data-phone-chip')).join(', ')}`,
      );
    await press(/^Chat\b/u, 'Chat chip');
    CssObserver.refresh();
    await turns(seen.clock, 500);
    const mark = seen.requests.length;
    await turns(seen.clock, IDLE_MS);
    return seen.requests.slice(mark);
  } finally {
    await close(seen);
  }
};

/**
 * What the chat asks in a window of idle time, which differs a little from run to run (a count that waits on a timer lands in one run
 * and not in the next): the MEDIAN over the runs of each line, so a line only the panel in one run asks never counts as the chat's.
 */
const typical = (runs: readonly (readonly string[])[]): string[] => {
  const counted = runs.map(count);
  const lines = new Set(runs.flat());
  return [...lines].flatMap(line => {
    const sorted = counted.map(run => run.get(line) ?? 0).sort((a, b) => a - b);
    const middle = sorted[Math.floor(sorted.length / 2)] ?? 0;
    return Array.from({ length: middle }, () => line);
  });
};

let chatRequests: string[] = [];
const afterHide = new Map<string, readonly string[]>();
let chatAfterHide: string[] = [];
let chatSockets: string[] = [];
let chatStreams = 0;
beforeAll(async () => {
  for (const panel of registryPanels()) ran.set(panel.key, await idle([panel.id], [panel.key]));
  const runs = [...ran.values()];
  chatRequests = common(runs.map(run => run.requests));
  chatSockets = common(runs.map(run => run.sockets));
  chatStreams = Math.min(...runs.map(run => run.eventStreams));
  for (const panel of registryPanels().filter(candidate => !MOUNTED_FROM_THE_START.has(candidate.key)))
    afterHide.set(panel.key, await hiddenAgain(panel));
  chatAfterHide = typical([...afterHide.values()]);
}, 240_000);
afterEach(() => {
  window.history.replaceState({}, '', '/');
});

describe('the registry the test reads', () => {
  test('it lists the ferret side panels, each once, and the ones this fix is about are among them', () => {
    const keys = registryPanels().map(panel => panel.key);
    expect(new Set(keys).size).toBe(keys.length);
    // A registry that listed nothing would make every row below pass without mounting a panel.
    expect(keys.length).toBeGreaterThanOrEqual(10);
    for (const known of ['terminals.console', 'ferrets.files', 'ferrets.ferret-info']) expect(keys).toContain(known);
    const ids = registryPanels().map(panel => panel.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('the lists name only panels that exist', () => {
    const keys = new Set(registryPanels().map(panel => panel.key));
    for (const key of [
      ...MOUNTED_FROM_THE_START,
      ...Object.keys(KEEPS_ASKING_FOR_NOW),
      ...Object.keys(ASKS_ONCE_FOR_NOW),
      ...Object.keys(LISTENS_WHILE_HIDDEN_FOR_NOW),
    ])
      expect(keys.has(key), `${key} is on a list but is not a panel of the registry`).toBe(true);
  });
});

describe('a ferret page at phone width, every side panel mounted and none on show', () => {
  test('a panel is mounted at its first showing, stays mounted after, and the harness tells shown from hidden', async () => {
    const seen = await open(['console']);
    try {
      const nameOf = (element: HTMLElement): string =>
        [element.textContent?.trim(), element.getAttribute('aria-label'), element.getAttribute('title')]
          .filter(part => part !== undefined && part !== null && part !== '')
          .join(' / ');
      const things = (): HTMLElement[] => [
        ...seen.container.ownerDocument.querySelectorAll<HTMLElement>(
          'button, [role="tab"], [role="menuitem"], [role="option"]',
        ),
      ];
      const find = (pattern: RegExp): HTMLElement | undefined =>
        things().find(element => pattern.test(nameOf(element)));
      const said = (): string =>
        things()
          .map(element => `"${nameOf(element)}"`)
          .join(' | ');
      // On a phone a side panel is opened from the "New tab" chip: the same way a person gets it on show.
      const add = find(/^New tab\b/u);
      expect(add, `the New tab chip; the page has: ${said()}`).toBeDefined();
      await interact(() => add?.click());
      const chip = find(/Console/u);
      expect(chip, `the Console choice; the page has: ${said()}`).toBeDefined();
      const box = (): Element | null => seen.container.querySelector('[data-panel="terminals.console"]');
      // Before it is opened the Console is not in the page at all: it has asked nothing and is not drawn.
      expect(box()?.childNodes.length ?? 0, 'the Console before its first showing').toBe(0);
      await interact(() => chip?.click());
      CssObserver.refresh();
      await turns(seen.clock, 4_000);
      // On show: mounted, drawn (by the stylesheet's rule), and read.
      expect(box()?.hasAttribute('data-phone-shown'), 'the Console on show is the one the stylesheet draws').toBe(true);
      expect(cssShown(box() as Element)).toBe(true);
      expect(box()?.childNodes.length ?? 0, 'the Console on show is mounted').toBeGreaterThan(0);
      // Back to the chat: it stays mounted (a terminal keeps its stream behind another tab), and is no longer drawn.
      const chat = find(/^Chat\b/u);
      expect(chat, `the Chat chip; the page has: ${said()}`).toBeDefined();
      await interact(() => chat?.click());
      CssObserver.refresh();
      await turns(seen.clock, 1_000);
      expect(box()?.childNodes.length ?? 0, 'the Console stays mounted once shown').toBeGreaterThan(0);
      expect(cssShown(box() as Element)).toBe(false);
    } finally {
      await close(seen);
    }
  }, 60_000);

  for (const panel of registryPanels()) {
    test(`${panel.key} asks nothing while it is not on show`, async () => {
      // A panel nobody opened is not mounted at all (so it cannot ask), except the few whose reads make the tab row.
      expect(
        ran.get(panel.key)?.drawn,
        `${panel.key}: mounted before its first showing, or not mounted when it must be`,
      ).toEqual(MOUNTED_FROM_THE_START.has(panel.key) ? [panel.key] : []);
      const asked = beyond(ran.get(panel.key)?.requests ?? [], chatRequests);
      const keepsAsking = [...asked].filter(([, times]) => times > 1);
      const mayKeepAsking = KEEPS_ASKING_FOR_NOW[panel.key];
      if (mayKeepAsking !== undefined) {
        expect(
          keepsAsking.length,
          `${panel.key} no longer keeps asking while hidden: take it off KEEPS_ASKING_FOR_NOW (${mayKeepAsking})`,
        ).toBeGreaterThan(0);
        return;
      }
      const asksOnce = [...asked].filter(([, times]) => times === 1).map(([line]) => line);
      expect(
        keepsAsking.map(
          ([line, times]) => `${panel.key} asked ${line} ${times} times in ${IDLE_MS / 1000} s while hidden`,
        ),
      ).toEqual([]);
      const allowed = ASKS_ONCE_FOR_NOW[panel.key];
      if (allowed === undefined)
        expect(asksOnce.map(line => `${panel.key} asked ${line} once while hidden`)).toEqual([]);
      else
        expect(
          asksOnce.length,
          `${panel.key} no longer asks while hidden: take it off ASKS_ONCE_FOR_NOW (${allowed})`,
        ).toBeGreaterThan(0);
    }, 60_000);

    if (!MOUNTED_FROM_THE_START.has(panel.key))
      test(`${panel.key} asks nothing once it has been shown and hidden again`, () => {
        const asked = beyond(afterHide.get(panel.key) ?? [], chatAfterHide);
        const allowed = KEEPS_ASKING_AFTER_HIDE_FOR_NOW[panel.key];
        const lines = [...asked].map(
          ([line, times]) =>
            `${panel.key} asked ${line} ${times} time(s) in ${IDLE_MS / 1000} s after it was hidden again`,
        );
        if (allowed === undefined) expect(lines).toEqual([]);
        else
          expect(
            lines.length,
            `${panel.key} no longer asks after being hidden again: take it off KEEPS_ASKING_AFTER_HIDE_FOR_NOW (${allowed})`,
          ).toBeGreaterThan(0);
      });

    test(`${panel.key} holds no event stream or socket open while it is not on show`, async () => {
      // A stream counts as DIALS of this panel's own page in its 30 s (not streams still open), and one beyond the chat is red only when a fresh
      // second page of the same panel dials it too: a panel that really holds one dials it every time, the chat's own late dial lands in one run only.
      const held = await holdsBeyondChat(
        panel,
        ran.get(panel.key) ?? { requests: [], sockets: [], eventStreams: 0, drawn: [] },
      );
      const { sockets, streams } = held;
      const listens = sockets.length > 0 || streams > 0;
      const allowed = LISTENS_WHILE_HIDDEN_FOR_NOW[panel.key];
      if (allowed === undefined)
        expect(
          listens ? [`${panel.key} holds ${sockets.join(', ') || `${streams} event stream(s)`} while hidden`] : [],
        ).toEqual([]);
      else
        expect(
          listens,
          `${panel.key} no longer listens while hidden: take it off LISTENS_WHILE_HIDDEN_FOR_NOW (${allowed})`,
        ).toBe(true);
    }, 60_000);
  }
});

describe('the baseline of what the chat asks by itself', () => {
  const times = (line: string, n: number): string[] => Array.from({ length: n }, () => line);
  // Three runs of the chat page on a loaded machine: how often it asks its own lines differs from run to run.
  const runs = [
    [...times('GET /v1/ferrets/zoe', 2), 'GET /v1/ferrets'],
    [...times('GET /v1/ferrets/zoe', 18), 'GET /v1/ferrets'],
    [...times('GET /v1/ferrets/zoe', 3), ...times('GET /v1/ferrets', 2)],
  ];

  test('it takes the most any run asked a line of the chat, so a busier run is no panel', () => {
    const baseline = common(runs);
    for (const run of runs) expect([...beyond(run, baseline)]).toEqual([]);
  });

  test('it still sees a panel that asks ONE line of its own, once', () => {
    const panel = [...(runs[0] ?? []), 'GET /v1/a-panel-line'];
    expect([...beyond(panel, common([...runs, panel]))]).toEqual([['GET /v1/a-panel-line', 1]]);
  });

  test("it keeps a line of the chat that one anomalously quiet run never asked: that run must not make it a panel's line", () => {
    const quiet: string[] = [];
    const baseline = common([...runs, quiet]);
    for (const run of runs) expect([...beyond(run, baseline)]).toEqual([]);
  });

  test('it counts a line only some of the runs have in full, as a panel line', () => {
    const panel = [...(runs[0] ?? []), ...times('GET /v1/only-this-panel', 4)];
    expect([...beyond(panel, common([...runs, panel]))]).toEqual([['GET /v1/only-this-panel', 4]]);
  });

  test('it sees a panel that asks a line of the chat more often than any run of the chat did', () => {
    const baseline = common(runs);
    const panel = [...times('GET /v1/ferrets/zoe', 19), 'GET /v1/ferrets'];
    expect([...beyond(panel, baseline)]).toEqual([['GET /v1/ferrets/zoe', 1]]);
  });
});
