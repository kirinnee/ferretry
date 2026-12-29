import { originOfUrl } from './document-origin.ts';
export { documentOrigin, originOfUrl } from './document-origin.ts';
import { isCodeBox, type PageFieldFacts } from '@ferretry/core-vault/contract';
import { recogniseBrowserChallenge } from '../../challenges/recognise.ts';
import { ask, objectOf, Refusal, IsolatedWorlds, type TrustedField } from './input-worlds.ts';
import { SessionInput } from './session-input.ts';
import { codeBoxes } from './code-boxes.ts';
import { boundedAction } from './form-action.ts';
import {
  BROWSER_INPUT_SHOT_MARGIN,
  BROWSER_INPUT_SHOT_MAX_SIDE,
  type BrowserInputClearJob,
  type BrowserInputClearOutcome,
  type BrowserInputDocument,
  type BrowserInputFacts,
  type BrowserInputFieldPointer,
  type BrowserInputObservation,
  type BrowserInputOutcome,
  type BrowserInputShot,
  type BrowserInputValue,
  BROWSER_INPUT_TEXT_MAX_CHARS,
} from './contracts.ts';
import type { NavigationEvidence } from './navigation-evidence.ts';
import { isOnTop, type SessionDocument } from './on-top.ts';
import { PAIRING_SCREEN_UNKNOWN, type PairingScreenState, readPairingScreen } from './pairing-screen.ts';
import {
  BROWSER_PROBE_TIMEOUT_MS,
  browserElementOf,
  browserSelectorOf,
  type ElementPage,
  type ElementTarget,
} from './element.ts';

/**
 * WHAT THE BROWSER WORKER DOES FOR THE INPUT BRIDGE (docs/input-requests.md, "Pages"): look at the fields an
 * agent pointed at, take a picture of them, and — only after checking that nothing changed — type an owner's
 * values into them.
 *
 * Written against {@link InputablePage} and {@link InputCdpSession}, the slices of a Playwright page and a
 * DevTools session these calls touch, so each rule is tested with fakes and no browser.
 *
 * THE BROWSER DECIDES, THE PAGE IS NOT ASKED. The agent's pointer (a ref or a selector) only says where to
 * look: Playwright resolves it in its own isolated world and holds the element. The element's IDENTITY is the
 * node Playwright's own DevTools session names for that handle ({@link InputHandle.describe}); the node, its
 * frame, its attributes, its box and the document all come from DevTools for that one node. The page's own
 * script is never asked anything about which element it is.
 *
 * Machine password changes check account, document and focus and insert or submit in one synchronous isolated-world
 * call. The page's own input/submit handlers still run inside that action. Owner writes keep the native input path.
 *
 * A VALUE NEVER LEAVES. It reaches {@link typeInputFields} and goes only as an input command argument; it is not logged, not
 * in any error this file throws or returns, and not in the answer, which is one of four words.
 */

/** A raw DevTools session on a page or on one of its out-of-process frames. */
export interface InputCdpSession {
  send(method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown>;
  /** Releases a session this code opened; absent on one it was lent. */
  detach?(): Promise<void>;
}

/** The body of a frame, as far as the text a read could show is looked at. */
interface InputFrameBody {
  first(): InputFrameBody;
  innerText?(options: { readonly timeout: number }): Promise<string>;
  ariaSnapshot?(options: { readonly timeout: number }): Promise<string>;
}

/** A frame of the page, as far as the input calls look at it. */
export interface InputFrame {
  url(): string;
  /** The frame this one is inside, or `null` for the page's main frame. */
  parentFrame(): InputFrame | null;
  /** The frame's own locator (Playwright's), for the text a read of the page could show inside it. */
  locator?(selector: string): InputFrameBody;
  /** The frame's markup. */
  content?(): Promise<string>;
}

/**
 * Who a handle holds, as the DevTools session that holds it says: the node (its `backendNodeId`, name and
 * attributes) and that session's TARGET. A backend node id is only unique inside one renderer, so the target is
 * half of the identity: the write must go through a session of the same target.
 */
export interface InputHeldNode {
  readonly node: unknown;
  readonly targetId: unknown;
}

/** The element a locator resolved, held while it is looked at. */
export interface InputHandle {
  ownerFrame(): Promise<InputFrame | null>;
  /**
   * The node this handle holds, as the DevTools session that holds it describes it (`DOM.describeNode` on the
   * handle's own remote object), and that session's target. This is the element's identity; no page script runs
   * to answer it.
   */
  describe(): Promise<InputHeldNode>;
  boundingBox(): Promise<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null>;
  isVisible(): Promise<boolean>;
  dispose(): Promise<void>;
}

/** The slice of a locator the input calls use: which element, and a hold on it. */
export interface InputLocator {
  first(): InputLocator;
  /** The element at this index of the ones it matches; a re-find looks at each candidate in turn. */
  nth(index: number): InputLocator;
  innerText?(options: { readonly timeout: number }): Promise<string>;
  ariaSnapshot?(options: { readonly timeout: number }): Promise<string>;
  count(): Promise<number>;
  elementHandle(options: { readonly timeout: number }): Promise<InputHandle | null>;
}

export interface InputablePage {
  locator(selector: string): InputLocator;
  isClosed(): boolean;
  url(): string;
  title(): Promise<string>;
  mainFrame(): InputFrame;
  frames(): readonly InputFrame[];
  /** Whether {@link frames} holds every frame the browser shows in the page. */
  isFrameListWhole(): Promise<boolean>;
  /** Playwright's page events: the dummy probe listens for any request while it runs. */
  on?(event: 'request', listener: () => void): unknown;
  off?(event: 'request', listener: () => void): unknown;
  /** How many WebSockets the page holds open (the worker tracks them): the probe never types where one is. */
  openSockets?(): number;
  /** How many WebSockets the page has ever opened: one opened and closed while the probe ran still counts. */
  socketsOpened?(): number;
}

/** How the page's DevTools sessions are reached. */
export interface InputCdp {
  /** The page's own session, which owns the main frame and every frame that runs in the same process as the page. */
  page(): Promise<InputCdpSession>;
  /** A session of its own for an out-of-process frame; it rejects for a frame the page session already owns. */
  frame(frame: InputFrame): Promise<InputCdpSession>;
}

/**
 * Which DevTools session owns each frame a look found, kept per page so the write can reach the same frame.
 * Looking again at a frame replaces its session and lets the old one go.
 */
export class InputFrameSessions {
  private readonly held = new Map<string, { readonly session: InputCdpSession; readonly owned: boolean }>();

  remember(frameId: string, session: InputCdpSession, owned: boolean): void {
    const previous = this.held.get(frameId);
    this.held.set(frameId, { session, owned });
    if (previous?.owned === true && previous.session !== session)
      void previous.session.detach?.().catch(() => undefined);
  }

  get(frameId: string): InputCdpSession | undefined {
    return this.held.get(frameId)?.session;
  }

  /** Lets every session this code opened go; the page is closed. */
  release(): void {
    for (const { session, owned } of this.held.values()) if (owned) void session.detach?.().catch(() => undefined);
    this.held.clear();
  }
}

/** The page the calls run on: Playwright's view of it, DevTools' sessions, and the card's name for it. */
export interface InputSubject {
  readonly pageId: string;
  readonly page: InputablePage;
  readonly cdp: InputCdp;
  readonly sessions: InputFrameSessions;
  /** The target's navigation history (`./navigation-evidence.ts`), when the worker keeps one. */
  readonly navigation?: () => NavigationEvidence;
  /**
   * The page's last DOM look for the pairing-screen HINT, and whether a JavaScript dialog is open on it. A page with a
   * dialog open is FROZEN: every DOM query waits for the dialog to be answered, so asking would hang the act that opened
   * it. While one is open the last look stands in (and no look yet is "marked": fail closed). The hint can only add a
   * refusal; the authority (the daemon's ledgers and the navigation history above) never touches the page's DOM.
   */
  readonly hint?: {
    readonly frozen: () => boolean;
    readonly last: () => PairingScreenState | undefined;
    readonly keep: (state: PairingScreenState) => void;
  };
  /** The worker's own timer (the clock is a port, never a global): a bounded wait for a title, the probe's second look. */
  readonly wait: (ms: number) => Promise<void>;
}

/** The world the write runs its few scripts in: created by DevTools per frame, so the page's overrides are not in it. */
/** Selects what a field holds with the browser's own `select`, not whatever `select` the page put on the element. */
const SELECT_CONTENTS =
  'function () { const p = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; if (typeof p.select === "function") p.select.call(this); }';
/**
 * The element that has focus, looked for through the documents it can sit in: a field in a same-origin
 * iframe or an open shadow root is not `document.activeElement` itself, its host is. A frame the page may
 * not look into stops the walk at the frame, which is not the field, and the write is refused.
 */
const ACTIVE_ELEMENT = `(() => {
  let element = document.activeElement;
  for (let depth = 0; depth < 16 && element; depth += 1) {
    const inner = (element.shadowRoot && element.shadowRoot.activeElement) || (element.contentDocument && element.contentDocument.activeElement);
    if (!inner) break;
    element = inner;
  }
  return element;
})()`;
/**
 * Listens on a field for the write that comes next, from the trusted world, and answers a function that says whether it arrived: the field
 * heard it, or holds something else than before. What it held stays in that world, until it is asked; only the yes or no leaves it.
 */
const WATCH_WRITE = `function () {
  /* watch the write */
  const proto = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : this instanceof HTMLInputElement ? HTMLInputElement.prototype : undefined;
  const read = proto && Object.getOwnPropertyDescriptor(proto, "value").get;
  const held = () => (read ? read.call(this) : undefined);
  let before = held();
  const names = ["beforeinput", "input"];
  let heard = false;
  const hear = () => { heard = true; };
  for (const name of names) EventTarget.prototype.addEventListener.call(this, name, hear, true);
  return () => {
    for (const name of names) EventTarget.prototype.removeEventListener.call(this, name, hear, true);
    const arrived = heard || held() !== before;
    before = undefined;
    return arrived;
  };
}`;
const WRITE_ARRIVED = 'function () { /* did the write arrive */ return this(); }';
/** The longest the look after a write may take: a page that opened a dialog, or left, does not answer. */
const WRITE_LOOK_MS = 750;
/** The longest the page's title may take when it is read for the challenge hint. */
const TITLE_WAIT_MS = 750;

/**
 * What the page says about a field, read in the trusted world (an isolated world: nothing the page defines is called, and
 * every method is taken from the prototype so a form's named children cannot shadow it): its label (`aria-label`, else the
 * text of what its `aria-labelledby` names, else its `<label>`s) and the form that owns it (the form it submits with, `form=`
 * included): its id, its name and its full canonical destination: the form's action, or the `formaction` of
 * its default submit button. A field with no form answers `form: null`. Only read, never trusted: every fact is compared
 * with itself across looks and, in the card's classifier, can only raise a field's care.
 */
const FIELD_READ = `function () {
  const clean = (s) => String(s || "").replace(/\\s+/g, " ").trim();
  const attr = (el, name) => Element.prototype.getAttribute.call(el, name);
  const get = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  const doc = get(Node.prototype, "ownerDocument").call(this);
  let label = clean(attr(this, "aria-label"));
  const by = attr(this, "aria-labelledby");
  if (!label && by) label = clean(by.split(/\\s+/).map((id) => { const e = Document.prototype.getElementById.call(doc, id); return e ? get(Node.prototype, "textContent").call(e) : ""; }).join(" "));
  const labels = this.labels;
  if (!label && labels && labels.length) label = clean(Array.from(labels).map((l) => get(Node.prototype, "textContent").call(l)).join(" "));
  const owner = this.form;
  let form = null;
  if (owner) {
    let raw = attr(owner, "action");
    const root = Node.prototype.getRootNode.call(owner);
    const query = root instanceof Document ? Document.prototype.querySelectorAll : DocumentFragment.prototype.querySelectorAll;
    const buttons = query.call(root, 'button, input[type="submit" i], input[type="image" i]');
    const button = Array.from(buttons).find((button) => button.form === owner && (button instanceof HTMLButtonElement ? button.type === 'submit' : true));
    const own = button ? attr(button, "formaction") : null;
    if (own !== null) raw = own;
    let action = "";
    try {
      const url = raw === null || raw === "" ? new URL(get(Document.prototype, "URL").call(doc)) : new URL(raw, get(Node.prototype, "baseURI").call(doc));
      action = url.href;
    } catch (error) { action = ""; }
    form = { id: clean(attr(owner, "id")), name: clean(attr(owner, "name")), action };
  }
  return { label, form };
}`;
const FIELD_LIMITS = { type: 32, autocomplete: 64, name: 128, id: 128, inputmode: 32, maxlength: 8 } as const;
const LABEL_LIMIT = 128;
const ACTION_LIMIT = 256;
const TAG_LIMIT = 32;
const FRAME_ID_LIMIT = 128;
const NAVIGATION_ID_LIMIT = 128;

/** What a field is, as the card draws it. */
type FieldAttributes = PageFieldFacts['field'];

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The Playwright release {@link playwrightNodeOf} was written against; a test pins the installed one to it. */
export const PLAYWRIGHT_REACHED_VERSION = '1.62.1';

/** The sentences this file throws: fixed, so no page text or value can be in one. */
const REFUSALS = {
  unidentified: 'the browser could not identify that field on the page',
  frameless: 'that field is not in a frame the browser can reach',
  noDocument: 'the page has no document to describe',
  nothingToShoot: 'none of the fields has a visible area to take a picture of',
  noPicture: 'the browser took no picture',
} as const;

/** The page differs from what the owner was shown; caught inside {@link typeInputFields} and never thrown out of it. */

/** https, or a page on this machine: what is typed does not cross a network in the clear. */
export function isSecureUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname));
  } catch {
    return false;
  }
}

const oneLine = (value: string, maximum: number): string => value.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, maximum);

/**
 * The fields of a node as DevTools describes it: its tag and the few attributes the card shows, cut to the
 * protocol's bounds and left out when empty. The same function reads the node at the look and at the write, so
 * a cut value compares equal to itself. The label and the form are not attributes of the node: the caller reads them
 * (`FIELD_READ`) and hands them in, and they are kept cut and on one line like the rest.
 */
export function inputFieldAttributes(node: unknown, label?: string, form?: FormRead | null): FieldAttributes {
  const described = (node ?? {}) as { readonly nodeName?: unknown; readonly attributes?: unknown };
  const raw = Array.isArray(described.attributes) ? (described.attributes as readonly unknown[]) : [];
  const attribute = (name: string): string | undefined => {
    for (let index = 0; index + 1 < raw.length; index += 2) {
      if (typeof raw[index] === 'string' && (raw[index] as string).toLowerCase() === name) {
        const value = raw[index + 1];
        return typeof value === 'string' ? value : undefined;
      }
    }
    return undefined;
  };
  const kept = (name: keyof typeof FIELD_LIMITS): { readonly [key: string]: string } => {
    const value = attribute(name);
    const text = value === undefined ? '' : oneLine(value, FIELD_LIMITS[name]);
    return text === '' ? {} : { [name]: text };
  };
  const tag = oneLine(typeof described.nodeName === 'string' ? described.nodeName.toLowerCase() : '', TAG_LIMIT);
  return {
    tag: tag === '' ? 'unknown' : tag,
    ...kept('type'),
    ...kept('autocomplete'),
    ...kept('name'),
    ...kept('id'),
    ...kept('inputmode'),
    ...kept('maxlength'),
    ...(label === undefined || oneLine(label, LABEL_LIMIT).trim() === ''
      ? {}
      : { label: oneLine(label, LABEL_LIMIT).trim() }),
    ...(form === undefined || form === null
      ? {}
      : {
          ...(form.id === '' ? {} : { formId: form.id }),
          ...(form.name === '' ? {} : { formName: form.name }),
          formAction: form.action,
          ...(form.digest === undefined ? {} : { formActionDigest: form.digest }),
          ...(form.originDigest === undefined ? {} : { formActionOriginDigest: form.originDigest }),
        }),
  };
}

/** The form that owns a field, as {@link FIELD_READ} answers it: its id and name (empty when it has none) and its action. */
interface FormRead {
  readonly id: string;
  readonly name: string;
  /** The safe display cut to the protocol's bound; the fingerprints always cover the whole action and origin. */
  readonly action: string;
  readonly digest?: string;
  readonly originDigest?: string;
}

const sameAttributes = (left: FieldAttributes, right: FieldAttributes): boolean =>
  left.tag === right.tag &&
  (['type', 'autocomplete', 'name', 'id', 'inputmode', 'maxlength'] as const).every(key => left[key] === right[key]);

/** The main frame's loader id: it changes with every navigation, so it names "this document". */
async function navigationIdOf(session: InputCdpSession): Promise<string> {
  const tree = await ask(session, 'Page.getFrameTree');
  const loaderId = objectOf(objectOf(tree.frameTree).frame).loaderId;
  if (typeof loaderId !== 'string' || loaderId === '') throw new Error(REFUSALS.noDocument);
  return loaderId.slice(0, NAVIGATION_ID_LIMIT);
}

/** How many frames below the main one a page may have before it is judged uninspectable. */
const MAX_FRAMES = 32;

/**
 * The host a frame's document really belongs to: its own address, or the nearest ancestor's for a frame with none of its
 * own (`about:blank`, `about:srcdoc`: they inherit their parent's origin), or the origin inside a `blob:`. A `data:` frame, or
 * one whose address says nothing, belongs to no host: `undefined`, so a caller fails closed.
 */
function frameHostOf(frame: InputFrame): string | undefined {
  for (let at: InputFrame | null = frame; at !== null; at = at.parentFrame()) {
    const url = at.url();
    if (url === '' || url === 'about:blank' || url === 'about:srcdoc') continue;
    try {
      const parsed = new URL(url.startsWith('blob:') ? url.slice('blob:'.length) : url);
      if (parsed.protocol === 'data:') return undefined;
      return parsed.host === '' ? undefined : parsed.host.toLowerCase();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** How often a look that has not answered re-checks whether a dialog has frozen the page under it. */
const FROZEN_POLL_MS = 250;

/**
 * A look at a page that may have a JavaScript dialog open. Such a page is FROZEN: every query that reaches its renderer
 * (the DOM, the frame tree) waits until the dialog is answered, and the dialog's own event can arrive just after the act
 * that opened it returned. So a look that has not answered re-checks, every beat, whether a dialog is now open, and if
 * so gives up (`undefined`) rather than hold the act that would answer it. No hint wired means no such check.
 */
async function unlessFrozen<T>(subject: InputSubject, look: () => Promise<T>): Promise<T | undefined> {
  const hint = subject.hint;
  if (hint === undefined) return await look();
  if (hint.frozen()) return undefined;
  let answered: { readonly value: T } | { readonly failed: unknown } | undefined;
  const pending = look().then(
    value => {
      answered = { value };
    },
    (failed: unknown) => {
      answered = { failed };
    },
  );
  while (answered === undefined) {
    await Promise.race([pending, subject.wait(FROZEN_POLL_MS)]);
    if (answered === undefined && hint.frozen()) return undefined;
  }
  if ('failed' in answered) throw answered.failed;
  return answered.value;
}

/** What the document says of itself while a dialog holds the page: nothing new, and never the same id as a real one. */
const FROZEN_NAVIGATION_ID = 'dialog-open';

/** The pairing-screen HINT look: the last look stands in while the page is frozen (none yet: marked, fail closed). */
async function lookAtPairingScreen(subject: InputSubject): Promise<PairingScreenState> {
  const looked = await unlessFrozen(subject, async () => {
    try {
      return await readPairingScreen(await subject.cdp.page());
    } catch {
      return PAIRING_SCREEN_UNKNOWN;
    }
  });
  return looked ?? subject.hint?.last() ?? PAIRING_SCREEN_UNKNOWN;
}

/** The page's current document, cheaply: no field is looked at. The hosts of the frames inside it are named too. */
export async function describeInputDocument(subject: InputSubject): Promise<BrowserInputDocument> {
  if (subject.page.isClosed()) throw new Error(REFUSALS.noDocument);
  const navigationId =
    (await unlessFrozen(subject, async () => await navigationIdOf(await subject.cdp.page()))) ?? FROZEN_NAVIGATION_ID;
  let host: string | undefined;
  let origin: string | undefined;
  try {
    const url = new URL(subject.page.url());
    host = url.host.toLowerCase() || undefined;
    origin = url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    host = undefined;
  }
  const main = subject.page.mainFrame();
  const frames = subject.page.frames().filter(frame => frame !== main);
  const hosts = frames.map(frameHostOf);
  // While a dialog holds the page nothing can be asked of it, and its id is no real document.
  const isWhole = (await unlessFrozen(subject, async () => await isFrameListWhole(subject))) ?? true;
  const unreadable = !isWhole || frames.length > MAX_FRAMES || hosts.some(each => each === undefined);
  const frameHosts = [...new Set(hosts.filter((each): each is string => each !== undefined))];
  const pairing = await lookAtPairingScreen(subject);
  if (pairing.seen >= 0) subject.hint?.keep(pairing);
  return {
    navigationId,
    ...(host === undefined ? {} : { host }),
    ...(origin === undefined ? {} : { origin }),
    ...(frameHosts.length === 0 ? {} : { frameHosts }),
    ...(unreadable ? { framesUnreadable: true as const } : {}),
    ...(pairing.marked ? { pairingScreen: true } : {}),
    pairingSeen: pairing.seen,
    ...(subject.navigation === undefined ? {} : { navigation: subject.navigation() }),
  };
}

/** How long the daemon waits for a page's text after a sign-in. */
const TEXT_WAIT_MS = 2_000;

/** A frame that does not answer in time counts as one that is missing. */
const isFrameListWhole = async (subject: InputSubject): Promise<boolean> =>
  await Promise.race([
    subject.page.isFrameListWhole().catch(() => false),
    subject.wait(TEXT_WAIT_MS).then(() => false),
  ]);

/**
 * Everything a ferret's read of the page could show, for the daemon's own look for a just-typed value: the main
 * frame's visible text and its accessibility snapshot (read by Playwright in its utility world, where a page's
 * overrides are not; the snapshot carries what text fields hold and accessible names), and the document's markup as
 * DevTools has it (attributes, hidden text), no page script asked. A part longer than
 * {@link BROWSER_INPUT_TEXT_MAX_CHARS} REFUSES: a value past a cut would read as "not there", which is a claim.
 */
export async function readInputText(subject: InputSubject): Promise<string> {
  if (subject.page.isClosed()) throw new Error(REFUSALS.noDocument);
  const body = subject.page.locator('body').first();
  if (body.innerText === undefined || body.ariaSnapshot === undefined) throw new Error(REFUSALS.noDocument);
  const session = await subject.cdp.page();
  const root = objectOf(objectOf(await ask(session, 'DOM.getDocument', { depth: 0 })).root).nodeId;
  if (typeof root !== 'number') throw new Error(REFUSALS.noDocument);
  const markup = objectOf(await ask(session, 'DOM.getOuterHTML', { nodeId: root })).outerHTML;
  const parts = [
    await body.innerText({ timeout: TEXT_WAIT_MS }),
    await body.ariaSnapshot({ timeout: TEXT_WAIT_MS }),
    typeof markup === 'string' ? markup : '',
  ];
  if (typeof markup !== 'string' || parts.some(part => part.length > BROWSER_INPUT_TEXT_MAX_CHARS))
    throw new Error(REFUSALS.noDocument);
  // EVERY frame's text too: a frame of another origin shows what its own document says, and a picture of the page shows it.
  // A frame that cannot be read (no locator, a timeout, too many, too long) refuses the whole read: a value past a frame
  // the check could not see would read as "not there".
  const main = subject.page.mainFrame();
  const frames = subject.page.frames().filter(frame => frame !== main);
  if (frames.length > MAX_FRAMES || !(await isFrameListWhole(subject))) throw new Error(REFUSALS.noDocument);
  const inner: string[] = [];
  for (const frame of frames) {
    if (frame.locator === undefined || frame.content === undefined) throw new Error(REFUSALS.noDocument);
    const frameBody = frame.locator('body').first();
    if (frameBody.innerText === undefined || frameBody.ariaSnapshot === undefined) throw new Error(REFUSALS.noDocument);
    inner.push(
      await frameBody.innerText({ timeout: TEXT_WAIT_MS }),
      await frameBody.ariaSnapshot({ timeout: TEXT_WAIT_MS }),
      await frame.content(),
      frame.url(),
    );
  }
  if (
    inner.some(part => part.length > BROWSER_INPUT_TEXT_MAX_CHARS) ||
    inner.join('').length > BROWSER_INPUT_TEXT_MAX_CHARS * 3
  )
    throw new Error(REFUSALS.noDocument);
  // A frame that came or went while the others were read was not looked at.
  const after = new Set(subject.page.frames());
  if (after.size !== frames.length + 1 || frames.some(frame => !after.has(frame)) || !(await isFrameListWhole(subject)))
    throw new Error(REFUSALS.noDocument);
  // The title and the address too: a page can echo a value into either (`document.title`, `history.replaceState`).
  return [...parts, ...inner, await titleOf(subject), subject.page.url()].join('\n');
}

async function titleOf(subject: InputSubject): Promise<string> {
  try {
    return await Promise.race([subject.page.title(), subject.wait(TITLE_WAIT_MS).then(() => '')]);
  } catch {
    return '';
  }
}

/**
 * The session of the TARGET that holds an element, found from the element's frame: that frame's own session when
 * it is out of process, else the nearest ancestor frame that has one, else the page's. Each candidate proves its
 * target id; one that is not `targetId` is let go and the next is tried, and none matching is a refusal — the
 * page's session is never used for a frame that runs in another target, because the same backend node id names
 * a different node there.
 */
async function sessionOfTarget(
  subject: InputSubject,
  frame: InputFrame,
  targetId: string,
): Promise<{ readonly session: InputCdpSession; readonly owned: boolean }> {
  const main = subject.page.mainFrame();
  for (let at: InputFrame | null = frame; at !== null && at !== main; at = at.parentFrame()) {
    const own = await subject.cdp.frame(at).catch(() => undefined);
    if (own === undefined) continue;
    if ((await targetOf(own)) === targetId) return { session: own, owned: true };
    await own.detach?.().catch(() => undefined);
  }
  const page = await subject.cdp.page();
  if ((await targetOf(page)) === targetId) return { session: page, owned: false };
  throw new Error(REFUSALS.unidentified);
}

/**
 * The documents around a target's, each with a session of its own while it is looked at, the nearest first. A frame that has none shares the
 * process of the one around it, and that one's hit test reaches into it.
 */
async function* documentsAround(
  subject: InputSubject,
  frame: InputFrame,
  targetId: string,
): AsyncGenerator<SessionDocument> {
  const main = subject.page.mainFrame();
  let isInside = true;
  for (let at: InputFrame | null = frame; at !== null && at !== main; at = at.parentFrame()) {
    const session = await subject.cdp.frame(at).catch(() => undefined);
    if (session === undefined) continue;
    try {
      const target = await targetOf(session);
      if (!isInside) yield { session, target };
      if (target === targetId) isInside = false;
    } finally {
      await session.detach?.().catch(() => undefined);
    }
  }
  const page = await subject.cdp.page();
  const target = await targetOf(page);
  if (target !== targetId) yield { session: page, target };
}

/** The target a session is attached to, or an empty string when it will not say. */
async function targetOf(session: InputCdpSession): Promise<string> {
  const info = objectOf(objectOf(await ask(session, 'Target.getTargetInfo').catch(() => ({}))).targetInfo);
  return typeof info.targetId === 'string' ? info.targetId : '';
}

/**
 * The node a Playwright element handle holds, as Playwright's own DevTools session describes it. Playwright
 * resolves a ref or a selector in its own isolated world and adopts the element by its backend node, so the
 * remote object it holds IS the element; asking that session to describe the object needs no page script.
 *
 * This reaches past Playwright's public API (the in-process connection's `toImpl`, the page delegate's
 * `_sessionForHandle` and that frame session's `_targetId`, the handle's `_objectId`), pinned with the Playwright
 * version the worker ships ({@link PLAYWRIGHT_REACHED_VERSION}; a test fails on a bump so the reach is checked again). Any
 * part that is not there is a refusal: a field whose identity cannot be proved is never observed.
 */
export async function playwrightNodeOf(handle: unknown): Promise<InputHeldNode> {
  const client = handle as { readonly _connection?: { toImpl?: (object: unknown) => unknown } } | null;
  const server = client?._connection?.toImpl?.(handle) as
    | {
        readonly _objectId?: unknown;
        readonly _page?: {
          readonly delegate?: {
            _sessionForHandle?: (
              object: unknown,
            ) => { readonly _client?: { send?: unknown }; readonly _targetId?: unknown } | undefined;
          };
        };
      }
    | undefined;
  const objectId = server?._objectId;
  const frameSession = server?._page?.delegate?._sessionForHandle?.(server);
  const session = frameSession?._client;
  const targetId = frameSession?._targetId;
  if (typeof objectId !== 'string' || typeof session?.send !== 'function' || typeof targetId !== 'string')
    throw new Error(REFUSALS.unidentified);
  const send = session.send as (method: string, params: Readonly<Record<string, unknown>>) => Promise<unknown>;
  return { node: objectOf(objectOf(await send.call(session, 'DOM.describeNode', { objectId })).node), targetId };
}

/** The number Chrome gives a frame Playwright lists, reached as in {@link playwrightNodeOf}; `undefined` when Playwright does not say. */
export function playwrightFrameIdOf(frame: unknown): string | undefined {
  const client = frame as { readonly _connection?: { toImpl?: (object: unknown) => unknown } } | null;
  const id = (client?._connection?.toImpl?.(frame) as { readonly _id?: unknown } | undefined)?._id;
  return typeof id === 'string' ? id : undefined;
}

/** Whether Playwright is attached to the frame with this number, in a process of its own; reached as in {@link playwrightNodeOf}. */
export function isPlaywrightAttachedTo(page: unknown, frameId: string): boolean {
  const client = page as { readonly _connection?: { toImpl?: (object: unknown) => unknown } } | null;
  const server = client?._connection?.toImpl?.(page) as
    | { readonly delegate?: { readonly _sessions?: { has?(id: string): unknown } } }
    | undefined;
  return server?.delegate?._sessions?.has?.(frameId) === true;
}

/** Looks at one field: its frame, node, attributes and box. `undefined` when the element is not on the page. */
async function observeField(
  subject: InputSubject,
  pointer: BrowserInputFieldPointer,
): Promise<PageFieldFacts | undefined> {
  let element: InputLocator;
  try {
    element = (await browserElementOf(
      subject.page as unknown as ElementPage,
      pointer.target as ElementTarget,
    )) as unknown as InputLocator;
    if ((await element.count().catch(() => 0)) === 0) return undefined;
  } catch {
    return undefined;
  }
  return await observeLocated(subject, pointer.id, element);
}

/**
 * Looks at the one element a locator holds, as the card's field `fieldId`: the node Playwright holds, described by
 * the session that holds it, then its frame, attributes and box. `undefined` when it holds none; a throw when the
 * element's identity cannot be proved.
 */
async function observeLocated(
  subject: InputSubject,
  fieldId: string,
  element: InputLocator,
): Promise<PageFieldFacts | undefined> {
  let handle: InputHandle | null;
  try {
    handle = await element.elementHandle({ timeout: BROWSER_PROBE_TIMEOUT_MS });
  } catch {
    return undefined;
  }
  if (handle === null) return undefined;
  try {
    const frame = await handle.ownerFrame();
    if (frame === null) throw new Error(REFUSALS.frameless);
    // The identity: the node Playwright holds, described by the session that holds it.
    const described = await handle.describe().catch(() => {
      throw new Error(REFUSALS.unidentified);
    });
    const held = objectOf(described.node);
    const backendNodeId = held.backendNodeId;
    const target = described.targetId;
    if (typeof backendNodeId !== 'number' || !Number.isSafeInteger(backendNodeId) || backendNodeId <= 0)
      throw new Error(REFUSALS.unidentified);
    if (typeof target !== 'string' || target === '') throw new Error(REFUSALS.unidentified);
    // The write's session is bound to the target that holds the handle, or there is none.
    const { session, owned } = await sessionOfTarget(subject, frame, target);
    // The same node, as the session the write will use names it: the same name and attributes, or a refusal.
    const node = objectOf(
      (
        await ask(session, 'DOM.describeNode', { backendNodeId }).catch(() => {
          throw new Error(REFUSALS.unidentified);
        })
      ).node,
    );
    if (node.backendNodeId !== backendNodeId || !sameNode(node, held)) throw new Error(REFUSALS.unidentified);
    const frameId = oneLine(target, FRAME_ID_LIMIT);
    // Playwright measures the element it holds, in the page's viewport whichever frame it is in.
    const measured = await handle.boundingBox().catch(() => null);
    const box =
      measured === null
        ? { x: 0, y: 0, w: 0, h: 0 }
        : { x: measured.x, y: measured.y, w: measured.width, h: measured.height };
    const visible = (await handle.isVisible().catch(() => false)) && box.w > 0 && box.h > 0;
    const covered = !(await isOnTop({ session, target, backendNodeId }, documentsAround(subject, frame, target)));
    subject.sessions.remember(frameId, session, owned);
    const read = await readField(session, backendNodeId);
    return {
      fieldId,
      frameOrigin: originOfUrl(frame.url()),
      frameId,
      ...(read.ownerFrame === undefined ? {} : { ownerFrame: read.ownerFrame }),
      ...(read.ownerLoader === undefined ? {} : { ownerLoader: read.ownerLoader }),
      ...(read.unread === true ? { unread: true as const } : {}),
      backendNodeId,
      field: inputFieldAttributes(node, read.label, read.form),
      box,
      visible,
      ...(covered ? { covered: true } : {}),
    };
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

/**
 * What the browser read about a field beyond its attributes: its label and form ({@link FIELD_READ}) and the DevTools
 * frame its document is in with that frame's loader. `unread` when ANY of it could not be read (never "absent": a field with
 * no label has an empty one, and one whose label could not be read is `unread`, which is never proved the same).
 */
interface FieldRead {
  readonly label?: string;
  readonly form?: FormRead | null;
  readonly ownerFrame?: string;
  readonly ownerLoader?: string;
  readonly unread?: true;
}

/** A form fact that does not fit the protocol's bounds (an action is cut and fingerprinted first), or an action that did not resolve, is not a fact: it is unread. */
const formFits = (form: FormRead): boolean =>
  form.action !== '' &&
  form.action.length <= ACTION_LIMIT &&
  form.id.length <= FIELD_LIMITS.id &&
  form.name.length <= FIELD_LIMITS.name &&
  oneLine(form.action, ACTION_LIMIT) === form.action &&
  oneLine(form.id, FIELD_LIMITS.id) === form.id &&
  oneLine(form.name, FIELD_LIMITS.name) === form.name;

/** The label and form the page gives the node, read in the trusted world (`FIELD_READ`). A throw is the caller's `unread`. */
async function pageReadOf(trusted: TrustedField, session: InputCdpSession): Promise<FieldRead> {
  const value = objectOf(
    objectOf(
      await ask(session, 'Runtime.callFunctionOn', {
        objectId: trusted.objectId,
        functionDeclaration: FIELD_READ,
        returnByValue: true,
      }),
    ).result,
  ).value;
  const read = objectOf(value);
  const form = read.form === null ? null : objectOf(read.form);
  if (typeof read.label !== 'string') throw new Refusal();
  if (
    form !== null &&
    (typeof form.id !== 'string' || typeof form.name !== 'string' || typeof form.action !== 'string')
  )
    throw new Refusal();
  const bounded = form === null ? undefined : boundedAction(form.action as string, ACTION_LIMIT);
  const owner =
    form === null || bounded === undefined
      ? null
      : {
          id: form.id as string,
          name: form.name as string,
          action: bounded.display,
          digest: bounded.digest,
          originDigest: bounded.originDigest,
        };
  if (owner !== null && !formFits(owner)) throw new Refusal();
  return { label: read.label, form: owner };
}

/**
 * The DevTools frame the node's document is in, from the session's Page frame tree (never the target id), and that frame's
 * loader id. The node's document is found as the root document of the session's frames or the content document of a frame's
 * owner element; a document no frame answers for is a throw.
 */
async function frameOfNode(
  session: InputCdpSession,
  trusted: TrustedField,
): Promise<{ readonly ownerFrame: string; readonly ownerLoader: string }> {
  const document = objectOf(
    objectOf(
      await ask(session, 'Runtime.callFunctionOn', {
        objectId: trusted.objectId,
        functionDeclaration:
          'function () { return Object.getOwnPropertyDescriptor(Node.prototype, "ownerDocument").get.call(this); }',
        returnByValue: false,
      }),
    ).result,
  );
  if (typeof document.objectId !== 'string') throw new Refusal();
  const wanted = objectOf((await ask(session, 'DOM.describeNode', { objectId: document.objectId })).node).backendNodeId;
  if (typeof wanted !== 'number') throw new Refusal();
  const frames: { readonly id: string; readonly loader: string }[] = [];
  const walk = (entry: unknown): void => {
    const frame = objectOf(objectOf(entry).frame);
    if (typeof frame.id === 'string' && typeof frame.loaderId === 'string' && frame.id !== '' && frame.loaderId !== '')
      frames.push({ id: frame.id.slice(0, FRAME_ID_LIMIT), loader: frame.loaderId.slice(0, NAVIGATION_ID_LIMIT) });
    const children = objectOf(entry).childFrames;
    if (Array.isArray(children)) for (const child of children as readonly unknown[]) walk(child);
  };
  walk(objectOf(await ask(session, 'Page.getFrameTree')).frameTree);
  const [root, ...below] = frames;
  if (root === undefined) throw new Refusal();
  const top = objectOf(
    objectOf(
      await ask(session, 'Runtime.evaluate', {
        expression: 'document',
        contextId: trusted.rootContextId,
        returnByValue: false,
      }),
    ).result,
  );
  if (typeof top.objectId === 'string') {
    const rootDocument = objectOf(
      (await ask(session, 'DOM.describeNode', { objectId: top.objectId })).node,
    ).backendNodeId;
    if (rootDocument === wanted) return { ownerFrame: root.id, ownerLoader: root.loader };
  }
  for (const frame of below) {
    const owner = objectOf(await ask(session, 'DOM.getFrameOwner', { frameId: frame.id })).backendNodeId;
    if (typeof owner !== 'number') continue;
    const inside = objectOf(
      objectOf(objectOf(await ask(session, 'DOM.describeNode', { backendNodeId: owner, depth: 1 })).node)
        .contentDocument,
    ).backendNodeId;
    if (inside === wanted) return { ownerFrame: frame.id, ownerLoader: frame.loader };
  }
  throw new Refusal();
}

/** Everything read about a field beyond its attributes, or `unread` for what could not be: one failed read never throws out. */
async function readField(
  session: InputCdpSession,
  backendNodeId: number,
  worlds: IsolatedWorlds = new IsolatedWorlds(),
): Promise<FieldRead> {
  let trusted: TrustedField;
  try {
    trusted = await worlds.resolve(session, backendNodeId);
  } catch {
    return { unread: true };
  }
  const [page, frame] = await Promise.all([
    pageReadOf(trusted, session).catch(() => undefined),
    frameOfNode(session, trusted).catch(() => undefined),
  ]);
  return {
    ...(page ?? {}),
    ...(frame ?? {}),
    ...(page === undefined || frame === undefined ? { unread: true as const } : {}),
  };
}

/** Two descriptions of one node agree: the same element name and the same attributes. */
function sameNode(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return (
    left.nodeName === right.nodeName && JSON.stringify(left.attributes ?? []) === JSON.stringify(right.attributes ?? [])
  );
}

/**
 * What the fields are, as the browser sees them: the page's origin and document, and for each field its
 * frame, node, attributes and box. A field whose element is not on the page answers `missing`.
 */
export async function observeInputFields(
  subject: InputSubject,
  fields: readonly BrowserInputFieldPointer[],
): Promise<BrowserInputObservation> {
  const observed: PageFieldFacts[] = [];
  for (const pointer of fields) {
    const found = await observeField(subject, pointer);
    if (found === undefined) return { ok: false, missing: pointer.id };
    observed.push(found);
  }
  return { ok: true, facts: await pageFactsOf(subject, observed) };
}

/** The page's own facts around fields that were looked at: its origin, whether it is secure, its document, a challenge. */
async function pageFactsOf(subject: InputSubject, observed: readonly PageFieldFacts[]): Promise<BrowserInputFacts> {
  const { page } = subject;
  const url = page.url();
  const challenge = recogniseBrowserChallenge({
    url,
    title: await titleOf(subject),
    frameUrls: page.frames().map(frame => frame.url()),
  });
  return {
    kind: 'page',
    pageId: subject.pageId,
    origin: originOfUrl(url),
    secure: isSecureUrl(url),
    navigationId: await navigationIdOf(await subject.cdp.page()),
    fields: [...observed],
    ...(challenge === undefined ? {} : { challenge }),
  } satisfies BrowserInputFacts;
}

/** The most elements a re-find looks at for one field: more than this many look-alikes is never one field. */
export const INPUT_REFIND_MAX_CANDIDATES = 8;

/**
 * A CSS string value, quoted, with a backslash and a quote escaped so the value cannot end the selector. The
 * attributes it quotes went through {@link inputFieldAttributes}, which leaves no control character in them.
 */
const cssString = (value: string): string => `"${value.replace(/[\\"]/gu, match => `\\${match}`)}"`;

/**
 * A selector for elements with a field's tag and the attributes the card recorded. A value cut at its limit is
 * matched by its start, since the element's own value is longer; {@link inputFieldAttributes} cuts the candidate
 * the same way, so the exact comparison after it still decides.
 */
export function inputFieldSelector(field: FieldAttributes): string {
  const tag = /^[a-z][a-z0-9-]*$/u.test(field.tag) ? field.tag : '*';
  const parts = (Object.keys(FIELD_LIMITS) as (keyof typeof FIELD_LIMITS)[]).map(name => {
    const value = field[name];
    if (value === undefined) return '';
    return `[${name}${value.length >= FIELD_LIMITS[name] ? '^=' : '='}${cssString(value)}]`;
  });
  // Named as CSS, so no part of a value is read as another selector engine.
  return `css=${tag}${parts.join('')}`;
}

/**
 * A candidate is the field the card showed: the same frame origin, tag and attributes, and the owner can see it. Its label,
 * form and frame are NOT compared here: they are what the Vault PROVES a replacement by (`replacedAsShown`), and a candidate
 * that differs in them is still shown to the owner on a redrawn card instead of being dropped as if it were not there.
 */
const isSameField = (want: PageFieldFacts, got: PageFieldFacts): boolean =>
  got.visible && got.frameOrigin === want.frameOrigin && sameAttributes(got.field, want.field);

/** The same node: a field fact names one node by its target and backend node id. */
const sameNodeAs = (left: PageFieldFacts, right: PageFieldFacts): boolean =>
  left.frameId === right.frameId && left.backendNodeId === right.backendNodeId;

/**
 * Every visible element of the page that is the field the card showed, found by its tag and attributes. Strict against the
 * page itself: more than {@link INPUT_REFIND_MAX_CANDIDATES} elements, one whose identity cannot be proved or that went away
 * while it was looked at, or one node met twice, makes the search `disturbed` (the first elements it could look at are still
 * returned, for the card to SHOW): a page that mutates while it is searched never narrows the field down to one.
 */
async function lookAlikes(
  subject: InputSubject,
  want: PageFieldFacts,
): Promise<{ readonly matches: PageFieldFacts[]; readonly disturbed: boolean }> {
  const alike = subject.page.locator(inputFieldSelector(want.field));
  const count = await alike.count().catch(() => 0);
  let disturbed = count > INPUT_REFIND_MAX_CANDIDATES;
  const matches: PageFieldFacts[] = [];
  const seen: PageFieldFacts[] = [];
  for (let index = 0; index < Math.min(count, INPUT_REFIND_MAX_CANDIDATES); index += 1) {
    const found = await observeLocated(subject, want.fieldId, alike.nth(index)).catch(() => undefined);
    if (found === undefined || seen.some(other => sameNodeAs(other, found))) {
      disturbed = true;
      continue;
    }
    seen.push(found);
    if (isSameField(want, found)) matches.push(found);
  }
  return { matches, disturbed };
}

/** One field of a re-find: the facts to use, and whether they are only what the card SHOWS (`ambiguous`: never typed). */
interface Refound {
  readonly field: PageFieldFacts;
  readonly ambiguous: boolean;
}

/**
 * One field of a re-find, in order: the node the owner approved, when it is still there; else the page's ONE look-alike.
 * Only those are ever typed into. Anything else is `ambiguous`: more than one candidate, or a search the page disturbed. The
 * agent's pointer then only chooses WHICH candidate the card shows (the first one when it names none of them), and no
 * candidate chosen that way is ever written to. No candidate at all is `missing`.
 */
async function refindField(
  subject: InputSubject,
  want: PageFieldFacts,
  pointer: BrowserInputFieldPointer | undefined,
): Promise<Refound | 'missing'> {
  const exact = await lookAlikes(subject, want);
  const { matches, disturbed } =
    exact.matches.length === 0 && isCodeBox(want.field)
      ? await codeBoxes({
          inputs: subject.page.locator('css=input:not([type="hidden"])'),
          want,
          maxCandidates: INPUT_REFIND_MAX_CANDIDATES,
          observe: input => observeLocated(subject, want.fieldId, input),
          sameNode: sameNodeAs,
        })
      : exact;
  const approved = matches.find(found => sameNodeAs(found, want));
  if (approved !== undefined) return { field: approved, ambiguous: disturbed };
  const [first, ...more] = matches;
  if (first === undefined) return 'missing';
  if (more.length === 0) return { field: first, ambiguous: disturbed };
  let shown = first;
  if (pointer !== undefined) {
    const named = subject.page.locator(browserSelectorOf(pointer.target as ElementTarget));
    if ((await named.count().catch(() => 0)) === 1) {
      const chosen = await observeLocated(subject, want.fieldId, named.first()).catch(() => undefined);
      shown = matches.find(found => chosen !== undefined && sameNodeAs(found, chosen)) ?? first;
    }
  }
  return { field: shown, ambiguous: true };
}

/**
 * THE FIELDS A CARD SHOWED, FOUND AGAIN after the page changed under it: a re-render replaced the node (a new
 * backend node id, so the agent's ref is stale), a countdown moved the box, or a reload made a new document.
 *
 * Each field is the node the owner approved when it is still there, else the ONE visible element of the page's main frame
 * (or an open shadow root) with the same tag and attributes. Every candidate is looked at exactly as
 * {@link observeInputFields} looks — the node Playwright holds, described by the session that holds it, with the label,
 * form and frame the browser read — so the identity is proved the same way. None is `missing`. Several, a search the page
 * disturbed, or two fields landing on one node is `ambiguous`: the facts are one candidate to SHOW, flagged, and nothing is
 * chosen to be written. It never types: the card is redrawn (or, for exactly one proved candidate, the Vault decides) and the
 * owner sends again. A CODE box with no look-alike (the page redrew it with other attributes) is found by what it is for
 * (`codeBoxes`, in `code-boxes.ts`): the best score wins, and two equally good boxes are `ambiguous`.
 */
export async function refindInputFields(
  subject: InputSubject,
  expected: BrowserInputFacts,
  fields: readonly BrowserInputFieldPointer[],
): Promise<BrowserInputObservation> {
  const found: PageFieldFacts[] = [];
  let ambiguous = false;
  for (const want of expected.fields) {
    const pointer = fields.find(each => each.id === want.fieldId);
    const refound = await refindField(subject, want, pointer);
    if (refound === 'missing') return { ok: false, missing: want.fieldId };
    if (refound.ambiguous || found.some(other => sameNodeAs(other, refound.field))) ambiguous = true;
    found.push(refound.field);
  }
  return { ok: true, facts: await pageFactsOf(subject, found), ...(ambiguous ? { ambiguous: true as const } : {}) };
}

/** Every fact two descriptions of a field's attributes carry agrees, one present on one side only included. */
function sameFacts(left: FieldAttributes, right: FieldAttributes): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof FieldAttributes)[]);
  return [...keys].every(key => left[key] === right[key]);
}

/**
 * The write's own proof, read afresh from the browser at the moment of the write: the node answers, with EVERY fact the card
 * was drawn from the same: its attributes, its label, the form that owns it and where that form sends what is typed, and
 * the DevTools frame its document is in with that frame's loader. A fact the browser cannot read now, or could not when the
 * card was drawn, is never the same: the value is not typed, and the owner is asked again.
 */
async function proveField(
  session: InputCdpSession,
  field: PageFieldFacts,
  worlds: IsolatedWorlds = new IsolatedWorlds(),
): Promise<void> {
  const node = objectOf((await ask(session, 'DOM.describeNode', { backendNodeId: field.backendNodeId })).node);
  const read = await readField(session, field.backendNodeId, worlds);
  if (field.unread === true || read.unread === true) throw new Refusal();
  if (field.ownerFrame === undefined || field.ownerLoader === undefined) throw new Refusal();
  if (read.ownerFrame !== field.ownerFrame || read.ownerLoader !== field.ownerLoader) throw new Refusal();
  if (!sameFacts(inputFieldAttributes(node, read.label, read.form), field.field)) throw new Refusal();
}

/** Whether the node a field fact names is still the same node, proved as {@link proveField} does. */
async function stillThere(
  subject: InputSubject,
  field: PageFieldFacts,
  worlds: IsolatedWorlds,
): Promise<InputCdpSession> {
  const session = subject.sessions.get(field.frameId);
  if (session === undefined) throw new Refusal();
  await proveField(session, field, worlds);
  return session;
}

/** Checks the page against what the owner was shown. Writes nothing. Throws {@link Refusal} on any difference. */
async function checkUnchanged(
  subject: InputSubject,
  expected: BrowserInputFacts,
  values: readonly BrowserInputValue[],
  worlds: IsolatedWorlds = new IsolatedWorlds(),
): Promise<Map<string, { readonly session: InputCdpSession; readonly field: PageFieldFacts }>> {
  const url = subject.page.url();
  if (originOfUrl(url) !== expected.origin) throw new Refusal();
  if ((await navigationIdOf(await subject.cdp.page())) !== expected.navigationId) throw new Refusal();
  const known = new Map<string, { readonly session: InputCdpSession; readonly field: PageFieldFacts }>();
  for (const field of expected.fields)
    known.set(field.fieldId, { session: await stillThere(subject, field, worlds), field });
  for (const value of values) if (!known.has(value.field)) throw new Refusal();
  return known;
}

/**
 * The last look before an insert, from the trusted world only: the document is still the one the owner was
 * shown, and the focused element — walked through same-origin frames and open shadow roots — is the approved
 * node. Nothing the page can override runs here, and the insert is the very next call.
 */
async function proveFocus(
  subject: InputSubject,
  expected: BrowserInputFacts,
  session: InputCdpSession,
  rootContextId: number,
  backendNodeId: number,
): Promise<void> {
  if ((await navigationIdOf(await subject.cdp.page())) !== expected.navigationId) throw new Refusal();
  const active = objectOf(
    objectOf(await ask(session, 'Runtime.evaluate', { expression: ACTIVE_ELEMENT, contextId: rootContextId })).result,
  );
  if (typeof active.objectId !== 'string') throw new Refusal();
  const node = objectOf((await ask(session, 'DOM.describeNode', { objectId: active.objectId })).node);
  if (node.backendNodeId !== backendNodeId) throw new Refusal();
}

/** Starts {@link WATCH_WRITE} on a field; `undefined` when the page gives nothing to ask afterwards. */
async function watchWrite(session: InputCdpSession, objectId: string): Promise<string | undefined> {
  const watch = objectOf(
    (await ask(session, 'Runtime.callFunctionOn', { objectId, functionDeclaration: WATCH_WRITE })).result,
  );
  return typeof watch.objectId === 'string' ? watch.objectId : undefined;
}

/**
 * Whether the field certainly did NOT get what was just inserted. Only a plain no counts: a page that went on to its next document with the
 * last figure of a code, or stands behind a dialog, cannot be asked any more, and that is no sign that the write went elsewhere.
 */
async function hasMissed(subject: InputSubject, session: InputCdpSession, watch: string | undefined): Promise<boolean> {
  if (watch === undefined) return false;
  const arrived = ask(session, 'Runtime.callFunctionOn', {
    objectId: watch,
    functionDeclaration: WRITE_ARRIVED,
    returnByValue: true,
  }).then(
    reply => objectOf(reply.result).value,
    () => undefined,
  );
  return (await Promise.race([arrived, subject.wait(WRITE_LOOK_MS)])) === false;
}

async function pressEnter(session: InputCdpSession): Promise<void> {
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await session.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text: '\r' });
  await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

/**
 * The one write. The page is checked against `expected` first — the same document and origin, and every
 * expected node answering with the same tag and attributes — and NOTHING is written if anything differs
 * (`target_changed`, or `target_gone` for a closed page). Then, for each value in order: resolve the node in
 * an isolated world of its frame, focus it, select what it holds with the browser's own `select`, prove from
 * that world that the document is unchanged and the focus is on the node, and insert the text. Owner writes use
 * native input and Enter; machine password changes bind the account/document/focus check and insert or form submit
 * into one synchronous isolated-world call.
 *
 * After an insert the field is asked whether it arrived; when it did not, nothing more is typed and no Enter is pressed.
 *
 * A failure before the first text is inserted writes nothing (`target_changed`); one at or after it may have
 * written part of the values (`uncertain`). Nothing is retried, and no error leaves this function: the answer
 * is a word, so a value cannot ride out in a message.
 */
export async function typeInputFields(
  subject: InputSubject,
  expected: BrowserInputFacts,
  values: readonly BrowserInputValue[],
  submit: boolean,
): Promise<BrowserInputOutcome> {
  if (subject.page.isClosed()) return 'target_gone';
  let began = false;
  let endWatch: (() => Promise<unknown>) | undefined;
  try {
    const worlds = new IsolatedWorlds();
    const known = await checkUnchanged(subject, expected, values, worlds);
    const bound = await SessionInput.bind(subject, expected, worlds);
    let last: InputCdpSession | undefined;
    let lastField: TrustedField | undefined;
    for (const value of values) {
      const target = known.get(value.field);
      if (target === undefined) throw new Refusal();
      const { backendNodeId } = target.field;
      const trusted = await worlds.resolve(target.session, backendNodeId);
      await target.session.send('DOM.focus', { backendNodeId });
      await target.session.send('Runtime.callFunctionOn', {
        objectId: trusted.objectId,
        functionDeclaration: SELECT_CONTENTS,
        returnByValue: true,
      });
      const watch = bound === undefined ? await watchWrite(target.session, trusted.objectId) : undefined;
      endWatch = async () => await hasMissed(subject, target.session, watch);
      // The last read of everything the card was drawn from, with the focus proof and the insert right after it.
      await proveField(target.session, target.field, worlds);
      if (bound !== undefined) {
        const result = await bound.perform(target.session, trusted, value.text);
        if (result !== 'refused') began = true;
        if (result !== 'acted') throw new Refusal();
      } else {
        await proveFocus(subject, expected, target.session, trusted.rootContextId, backendNodeId);
        began = true;
        await target.session.send('Input.insertText', { text: value.text });
        endWatch = undefined;
        if (await hasMissed(subject, target.session, watch)) throw new Refusal();
      }
      last = target.session;
      lastField = trusted;
    }
    if (submit && last !== undefined) {
      if (bound !== undefined && lastField !== undefined) {
        if ((await bound.perform(last, lastField)) !== 'acted') throw new Refusal();
      } else await pressEnter(last);
    }
    return 'typed';
  } catch {
    // Refused before the insert: the listeners, and what the field held, do not stay behind on the page.
    await endWatch?.();
    if (began) return 'uncertain';
    return subject.page.isClosed() ? 'target_gone' : 'target_changed';
  }
}

/**
 * Empties every password input of the field's document, and the field itself, when the page is hidden: registered in the
 * TRUSTED world (the page can neither see nor remove it), with that world's own value setter. It holds no value. Once
 * per document per world.
 */
const ARM_PAGEHIDE =
  'function () { const doc = this.ownerDocument; const view = doc && doc.defaultView; if (!view) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set; if (!set) return false; const node = this; const empty = () => { for (const input of doc.querySelectorAll("input")) if (String(input.type).toLowerCase() === "password") set.call(input, ""); if (node instanceof HTMLInputElement) set.call(node, ""); }; view.addEventListener("pagehide", empty, { capture: true }); return true; }';

/**
 * A GRANT FILL ARMS ITS `pagehide` CLEAR before its write, as a call of its own (docs/input-requests.md, "Standing rule
 * fills"). The page is checked against `expected` exactly as a write is; then each named field that is a password input
 * gets the listener from the trusted world. Anything off (another document, a node that changed, a field that is not a
 * password input, a world that won't hold it) is `refused`, and the daemon then types nothing. No value is involved.
 */
export async function armInputFields(
  subject: InputSubject,
  expected: BrowserInputFacts,
  fieldIds: readonly string[],
): Promise<'armed' | 'refused'> {
  if (subject.page.isClosed() || fieldIds.length === 0) return 'refused';
  try {
    const known = await checkUnchanged(
      subject,
      expected,
      fieldIds.map(field => ({ field, text: '' })),
    );
    const worlds = new IsolatedWorlds();
    for (const field of fieldIds) {
      const target = known.get(field);
      if (target === undefined || target.field.field.type?.toLowerCase() !== 'password') return 'refused';
      const trusted = await worlds.resolve(target.session, target.field.backendNodeId);
      const armed = objectOf(
        objectOf(
          await ask(target.session, 'Runtime.callFunctionOn', {
            objectId: trusted.objectId,
            functionDeclaration: ARM_PAGEHIDE,
            returnByValue: true,
          }),
        ).result,
      ).value;
      if (armed !== true) return 'refused';
    }
    return 'armed';
  } catch {
    return 'refused';
  }
}

const dimensionsOf = (value: unknown): { readonly width: number; readonly height: number } | undefined => {
  const viewport = objectOf(value);
  const { clientWidth: width, clientHeight: height } = viewport;
  return typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0
    ? { width, height }
    : undefined;
};

/**
 * A picture of the part of the page the fields are in: the union of their boxes plus a margin, clamped to
 * the viewport and to {@link BROWSER_INPUT_SHOT_MAX_SIDE}. `clip` is in viewport CSS pixels, where the boxes
 * are; the capture itself is asked for in page coordinates, which is what DevTools clips in.
 */
export async function shootInputFields(session: InputCdpSession, facts: BrowserInputFacts): Promise<BrowserInputShot> {
  const boxes = facts.fields.map(field => field.box).filter(box => box.w > 0 && box.h > 0);
  if (boxes.length === 0) throw new Error(REFUSALS.nothingToShoot);
  const metrics = await ask(session, 'Page.getLayoutMetrics');
  const viewport = objectOf(metrics.cssVisualViewport);
  const size = dimensionsOf(viewport);
  if (size === undefined) throw new Error(REFUSALS.noPicture);
  const left = Math.max(0, Math.floor(Math.min(...boxes.map(box => box.x)) - BROWSER_INPUT_SHOT_MARGIN));
  const top = Math.max(0, Math.floor(Math.min(...boxes.map(box => box.y)) - BROWSER_INPUT_SHOT_MARGIN));
  const right = Math.min(
    size.width,
    Math.ceil(Math.max(...boxes.map(box => box.x + box.w)) + BROWSER_INPUT_SHOT_MARGIN),
  );
  const bottom = Math.min(
    size.height,
    Math.ceil(Math.max(...boxes.map(box => box.y + box.h)) + BROWSER_INPUT_SHOT_MARGIN),
  );
  const w = Math.min(right - left, BROWSER_INPUT_SHOT_MAX_SIDE);
  const h = Math.min(bottom - top, BROWSER_INPUT_SHOT_MAX_SIDE);
  if (w <= 0 || h <= 0) throw new Error(REFUSALS.nothingToShoot);
  const pageX = typeof viewport.pageX === 'number' ? viewport.pageX : 0;
  const pageY = typeof viewport.pageY === 'number' ? viewport.pageY : 0;
  const shot = await ask(session, 'Page.captureScreenshot', {
    format: 'png',
    clip: { x: left + pageX, y: top + pageY, width: w, height: h, scale: 1 },
    captureBeyondViewport: false,
  });
  if (typeof shot.data !== 'string' || shot.data === '') throw new Error(REFUSALS.noPicture);
  return { pngBase64: shot.data, clip: { x: left, y: top, w, h } };
}

/** What the dummy probe came to: the throwaway value showed nowhere, it showed, or the probe stopped. */
export type BrowserInputProbeOutcome = 'hidden' | 'shown' | 'aborted';

/** The field's value, read from the trusted world. */
const VALUE_OF = 'function () { return typeof this.value === "string" ? this.value : null; }';

/**
 * Empties a field the native way when Backspace did not: the element prototype's own value setter (not one the page
 * defined), then an `input` event so a framework's state follows. Run in the trusted world.
 */
const CLEAR_VALUE =
  'function () { const p = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const set = Object.getOwnPropertyDescriptor(p, "value")?.set; if (set) set.call(this, ""); this.dispatchEvent(new Event("input", { bubbles: true })); }';

/** Whether a field's document is the top window's: asked in the trusted world. */
const IN_MAIN_FRAME =
  'function () { const view = this.ownerDocument && this.ownerDocument.defaultView; return view !== null && view === view.top; }';

/** How long the probe waits before its second look: an echo a page draws after a short debounce is still seen. */
export const PROBE_SECOND_LOOK_MS = 750;

/**
 * Selects what a field holds and deletes it with a Backspace key: an edit the page sees as one (a framework's own
 * state follows), never Enter, never a blur.
 */
async function emptyField(session: InputCdpSession, objectId: string): Promise<void> {
  await session.send('Runtime.callFunctionOn', { objectId, functionDeclaration: SELECT_CONTENTS, returnByValue: true });
  const key = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 };
  await session.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await session.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

/** What a field holds now, from the trusted world; `undefined` when it is not a text field. */
async function fieldValue(session: InputCdpSession, objectId: string): Promise<string | undefined> {
  const value = objectOf(
    objectOf(
      await ask(session, 'Runtime.callFunctionOn', { objectId, functionDeclaration: VALUE_OF, returnByValue: true }),
    ).result,
  ).value;
  return typeof value === 'string' ? value : undefined;
}

/** Empties a field and proves it: Backspace first, the native setter if that did not do it. Whether it is empty now. */
async function cleared(session: InputCdpSession, objectId: string): Promise<boolean> {
  await emptyField(session, objectId);
  if ((await fieldValue(session, objectId)) === '') return true;
  await session.send('Runtime.callFunctionOn', { objectId, functionDeclaration: CLEAR_VALUE, returnByValue: true });
  return (await fieldValue(session, objectId)) === '';
}

/**
 * THE DUMMY PROBE (docs/input-requests.md, "How long the lock lasts"): whether ONE password field shows what is typed
 * into it in the page's text. The page is checked against `expected` exactly as a write is; the field must be in the
 * page's main frame and EMPTY (a value someone put there is never wiped); the page must hold no WebSocket open (a
 * socket can carry every keystroke unseen) and the browser must be able to report requests. Then a throwaway value
 * (`dummy`) is typed the way the owner's value will be, the page's text is searched for it at once and again after
 * {@link PROBE_SECOND_LOOK_MS}, and the field is emptied and proven empty. Never Enter, never another field.
 *
 * `aborted` (and so the full lock) whenever anything is off: any request or another document while it ran, a socket
 * opened, a field that would not empty, a page that could not be read whole. The test value is never left behind
 * when the field can be emptied at all; the owner's own write selects and replaces whatever is there.
 */
export async function probeInputFields(
  subject: InputSubject,
  expected: BrowserInputFacts,
  fieldIds: readonly string[],
  dummy: string,
  wait: (ms: number) => Promise<void> = subject.wait,
): Promise<BrowserInputProbeOutcome> {
  const { page } = subject;
  const [field] = fieldIds;
  if (page.isClosed() || page.on === undefined || page.off === undefined) return 'aborted';
  if (page.openSockets === undefined || page.socketsOpened === undefined) return 'aborted';
  if (field === undefined || fieldIds.length !== 1 || page.openSockets() > 0) return 'aborted';
  const socketsBefore = page.socketsOpened();
  let requests = 0;
  const heard = (): void => {
    requests += 1;
  };
  page.on('request', heard);
  let typed: { readonly session: InputCdpSession; readonly objectId: string } | undefined;
  try {
    const known = await checkUnchanged(subject, expected, [{ field, text: dummy }]);
    const target = known.get(field);
    if (target === undefined) return 'aborted';
    const { backendNodeId } = target.field;
    const trusted = await new IsolatedWorlds().resolve(target.session, backendNodeId);
    // Only a field of the main frame: the text the probe reads is the main frame's.
    const main = objectOf(
      objectOf(
        await ask(target.session, 'Runtime.callFunctionOn', {
          objectId: trusted.objectId,
          functionDeclaration: IN_MAIN_FRAME,
          returnByValue: true,
        }),
      ).result,
    ).value;
    if (main !== true) return 'aborted';
    if ((await fieldValue(target.session, trusted.objectId)) !== '') return 'aborted';
    await target.session.send('DOM.focus', { backendNodeId });
    await proveFocus(subject, expected, target.session, trusted.rootContextId, backendNodeId);
    typed = { session: target.session, objectId: trusted.objectId };
    await target.session.send('Input.insertText', { text: dummy });
    let shown = (await readInputText(subject)).includes(dummy);
    if (!shown) {
      await wait(PROBE_SECOND_LOOK_MS);
      shown = (await readInputText(subject)).includes(dummy);
    }
    const empty = await cleared(typed.session, typed.objectId);
    if (empty) typed = undefined;
    if (!empty || requests > 0 || page.socketsOpened() !== socketsBefore) return 'aborted';
    if ((await navigationIdOf(await subject.cdp.page())) !== expected.navigationId) return 'aborted';
    return shown ? 'shown' : 'hidden';
  } catch {
    return 'aborted';
  } finally {
    // A probe that stopped part way still empties what it typed, best effort; the owner's write selects and replaces.
    if (typed !== undefined) await cleared(typed.session, typed.objectId).catch(() => false);
    page.off('request', heard);
  }
}

/**
 * Empties the field when it still holds ANY value: connected, and not empty. Whatever it holds, so a character added
 * during the hold can't keep the password in it. Run in the trusted world with that world's own value setter, then an
 * `input` event so a framework's state follows. Answers one word; the value never leaves the page.
 */
const CLEAR_IF_HELD =
  'function () { if (!this.isConnected) return "moved"; if (typeof this.value !== "string" || this.value === "") return "moved"; const proto = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const set = Object.getOwnPropertyDescriptor(proto, "value")?.set; if (!set) return "unknown"; set.call(this, ""); this.dispatchEvent(new Event("input", { bubbles: true })); return this.value === "" ? "cleared" : "unknown"; }';

/** Whether DevTools said the node is no longer in the page at all: the one failure that means "nothing holds it". */
const nodeGone = (error: unknown): boolean =>
  error instanceof Error && /no node (with given id )?found/iu.test(error.message);

/**
 * A GRANT FILL'S CHECK BEFORE ITS PAGE HOLD ENDS (docs/input-requests.md, "Standing rule fills"): is a password it typed still
 * sitting in a field? A closed page, another document, or a node DevTools says is gone holds nothing (`moved`). A field
 * that still holds a value is emptied (`cleared`). Every other failure on the same document (a frame whose session is
 * missing, any other DevTools error) is `unknown`, which the daemon reads as a stop. The job names nodes only.
 */
export async function clearInputFields(
  subject: InputSubject,
  job: BrowserInputClearJob,
): Promise<BrowserInputClearOutcome> {
  if (subject.page.isClosed()) return 'moved';
  try {
    if ((await navigationIdOf(await subject.cdp.page())) !== job.navigationId) return 'moved';
    const worlds = new IsolatedWorlds();
    let cleared = false;
    for (const field of job.fields) {
      const session = subject.sessions.get(field.frameId);
      if (session === undefined) return 'unknown';
      try {
        await ask(session, 'DOM.describeNode', { backendNodeId: field.backendNodeId });
      } catch (error) {
        if (nodeGone(error)) continue;
        return 'unknown';
      }
      const trusted = await worlds.resolve(session, field.backendNodeId);
      const answered = await ask(session, 'Runtime.callFunctionOn', {
        objectId: trusted.objectId,
        functionDeclaration: CLEAR_IF_HELD,
        returnByValue: true,
      });
      const word = objectOf(answered.result).value;
      if (answered.exceptionDetails !== undefined || (word !== 'cleared' && word !== 'moved')) return 'unknown';
      if (word === 'cleared') cleared = true;
    }
    return cleared ? 'cleared' : 'moved';
  } catch {
    return 'unknown';
  }
}
