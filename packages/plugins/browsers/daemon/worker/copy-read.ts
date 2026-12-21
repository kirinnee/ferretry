import { type BrowserElementTarget } from '../../contract/wire/target.ts';
import { COPY_VALUE_MAX_BYTES, type CopyElementPart } from '../pages/copy-contracts.ts';
import type { BrowserCopyRead } from '../pages/copy-contracts.ts';
import { documentOrigin } from '../target/lib/fields.ts';
import { browserSelectorOf } from '../pages/page-acts.ts';

/** The slice of an element handle a copy read uses: its frame, one read inside the page, and letting it go. */
export interface CopyHandle {
  ownerFrame(): Promise<object | null>;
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
  /** One read inside the page's main document (Playwright's `page.evaluate`). */
  evaluate<R>(read: () => R): Promise<R>;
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
  const origin = documentOrigin(await page.evaluate(readOrigin).catch(() => undefined));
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
    const found = await handle.evaluate(readPart, {
      part,
      attribute: attribute ?? '',
      limit: COPY_VALUE_MAX_BYTES + 1,
    });
    const frameOrigin = documentOrigin(found?.origin);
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
): { readonly text: string; readonly editable: boolean; readonly origin: unknown } | null {
  const node = element as {
    innerText?: string;
    textContent?: string | null;
    value?: unknown;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const text =
    part === 'attribute'
      ? (node.getAttribute?.(attribute) ?? null)
      : part === 'value'
        ? typeof node.value === 'string'
          ? node.value
          : null
        : (node.innerText ?? node.textContent ?? null);
  // The security origin of the SAME document the value is read from, in the same call.
  const origin = (globalThis as { origin?: unknown }).origin;
  return text === null ? null : { text: text.slice(0, limit), editable: node.isContentEditable === true, origin };
}

/** Runs IN the page: the main document's security origin. */
function readOrigin(): unknown {
  return (globalThis as { origin?: unknown }).origin;
}
