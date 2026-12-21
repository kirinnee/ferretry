import { documentOrigin, originOfUrl } from '../target/lib/fields.ts';
import { frameDocument, type FrameOriginCdp } from './frame-origin.ts';
import type { BrowserElementTarget } from '../../contract/wire/target.ts';
import { COPY_VALUE_MAX_BYTES, type CopyElementPart } from '../pages/copy-contracts.ts';
import type { BrowserCopyRead } from '../pages/copy-contracts.ts';
import { browserSelectorOf } from '../pages/page-acts.ts';

/** The supplying frame object, held by identity while its document is read. */
export interface CopyFrame {
  url(): string;
  isDetached(): boolean;
}

export interface CopyIdentity {
  readonly frameId: string;
  readonly backendNodeId: number;
  readonly cdp: FrameOriginCdp;
}

export interface CopyHandle {
  ownerFrame(): Promise<CopyFrame | null>;
  /** Browser identities of THIS handle and its owning frame, never a URL lookup. */
  identity(frame: CopyFrame): Promise<CopyIdentity | undefined>;
  evaluate<R, A>(read: (element: unknown, argument: A) => R, argument: A): Promise<R>;
  dispose(): Promise<void>;
}

export interface CopyLocator {
  first(): CopyLocator;
  count(): Promise<number>;
  elementHandle(options: { readonly timeout: number }): Promise<CopyHandle | null>;
}

/** The page a copy is read from: Playwright's view of it. */
export interface CopyablePage {
  locator(selector: string): CopyLocator;
  /** The browser's own security origin of the main document, `null` when it cannot be trusted. */
  frameOrigin(): Promise<string>;
}

/** How long the element may take to be found before the read says it is missing. */
const COPY_PROBE_TIMEOUT_MS = 1_000;

/**
 * Reads one element's text, a field's value or one attribute, for a secure copy (copy-contracts.ts). Where it
 * was read is the browser's own answer: the page's and the frame's origin and `navigationId` (from `document`,
 * the same loader id the input bridge holds a page by), read before AND after the value: a page that navigated
 * in between answers `changed` and nothing, so a value is never filed under a document it was not read from. A
 * value is cut at one character over the cap: enough for the daemon to refuse it as too long, never the whole
 * of a huge one.
 */
export async function readCopyElement(
  page: CopyablePage,
  document: () => Promise<{ readonly navigationId: string }>,
  target: BrowserElementTarget,
  part: CopyElementPart,
  attribute?: string,
): Promise<BrowserCopyRead> {
  const { navigationId } = await document();
  const origin = await page.frameOrigin().catch(() => 'null');
  let handle: CopyHandle | null;
  try {
    const element = page.locator(browserSelectorOf(target)).first();
    if ((await element.count().catch(() => 0)) === 0) return { ok: false, reason: 'missing' };
    handle = await element.elementHandle({ timeout: COPY_PROBE_TIMEOUT_MS });
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (handle === null) return { ok: false, reason: 'missing' };
  try {
    const frame = await handle.ownerFrame();
    if (frame === null) return { ok: false, reason: 'missing' };
    const identity = await handle.identity(frame).catch(() => undefined);
    if (identity === undefined || frame.isDetached()) return { ok: false, reason: 'changed' };
    const { cdp, frameId, backendNodeId } = identity;
    const before = await frameDocument(cdp, frameId);
    const address = frame.url();
    if (before === undefined || before.origin !== originOfUrl(address) || origin === 'null')
      return { ok: false, reason: 'changed' };
    // Page JavaScript can replace window.origin. It has NO authority, but a mismatch is a reason to refuse.
    const declared = await handle.evaluate(
      element => (element as { ownerDocument: Document }).ownerDocument.defaultView?.origin,
      undefined,
    );
    if (declared !== before.origin) return { ok: false, reason: 'changed' };
    const world = (await cdp.send('Page.createIsolatedWorld', {
      frameId,
      worldName: 'ferretry-secure-copy',
      grantUniveralAccess: false,
    })) as { executionContextId?: number };
    if (typeof world.executionContextId !== 'number') return { ok: false, reason: 'changed' };
    const resolved = (await cdp.send('DOM.resolveNode', {
      backendNodeId,
      executionContextId: world.executionContextId,
    })) as { object?: { objectId?: string } };
    const objectId = resolved.object?.objectId;
    if (typeof objectId !== 'string') return { ok: false, reason: 'changed' };
    let found: ReturnType<typeof readPart> | undefined;
    try {
      // Value AND origin, in ONE invocation in the worker's isolated world of the handle's OWN frame.
      const answer = (await cdp.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function(argument) { return (${readPart.toString()})(this, argument); }`,
        arguments: [{ value: { part, attribute: attribute ?? '', limit: COPY_VALUE_MAX_BYTES + 1 } }],
        returnByValue: true,
      })) as { result?: { value?: ReturnType<typeof readPart> }; exceptionDetails?: unknown };
      if (answer.exceptionDetails !== undefined) return { ok: false, reason: 'changed' };
      found = answer.result?.value;
    } finally {
      await cdp.send('Runtime.releaseObject', { objectId }).catch(() => undefined);
    }
    const after = await frameDocument(cdp, frameId);
    if (
      frame.isDetached() ||
      frame.url() !== address ||
      after === undefined ||
      before.loaderId !== after.loaderId ||
      before.origin !== after.origin ||
      found?.origin !== before.origin ||
      documentOrigin(found?.origin) === 'null'
    )
      return { ok: false, reason: 'changed' };
    const frameOrigin = found.origin;
    const value = found?.text;
    if (typeof value !== 'string' || value === '') return { ok: false, reason: 'empty' };
    if ((await document()).navigationId !== navigationId) return { ok: false, reason: 'changed' };
    return {
      ok: true,
      value,
      origin,
      frameOrigin,
      navigationId,
      ...(found?.editable === true ? { editable: true } : {}),
    };
  } catch {
    return { ok: false, reason: 'changed' };
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

/**
 * Runs IN the page: the part asked for, as text, cut at `limit` characters, and whether the element is one anyone
 * may type into (`isContentEditable` covers an element inside an editable one); nothing when there is no text.
 */
function readPart(
  element: unknown,
  { part, attribute, limit }: { readonly part: CopyElementPart; readonly attribute: string; readonly limit: number },
): { readonly text: string; readonly editable: boolean; readonly origin: string } | null {
  const node = element as {
    readonly ownerDocument: Document;
    readonly isConnected: boolean;
    innerText?: string;
    textContent?: string | null;
    value?: unknown;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (!node.isConnected || node.ownerDocument !== document) return null;
  const origin = location.origin;
  const text =
    part === 'attribute'
      ? (node.getAttribute?.(attribute) ?? null)
      : part === 'value'
        ? typeof node.value === 'string'
          ? node.value
          : null
        : (node.innerText ?? node.textContent ?? null);
  return { text: text?.slice(0, limit) ?? '', editable: node.isContentEditable === true, origin };
}
