import type { CDPSession, Page } from 'playwright-core';
import type { BrowserInputFacts, BrowserInputValue } from '../../target/lib/contracts.ts';
import { documentsIn, FRAME_UNREAD, PageFrames } from './frames.ts';
import type { CaptureValues } from './values.ts';

export interface CaptureRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export interface CaptureScan {
  readonly rects: readonly CaptureRect[];
  readonly filled: boolean;
  /** What {@link rects} measures, as nodes of the page's own document: a cover on them stays right when they move. */
  readonly hides: readonly number[];
}
/** The elements that show another document. */
const FRAMES = new Set(['IFRAME', 'FRAME', 'FENCEDFRAME', 'OBJECT', 'EMBED']);
/** An element that may show a document, by either of the names Chrome gives it. */
interface FrameElement {
  readonly session: CDPSession;
  readonly node: { readonly nodeId: number } | { readonly backendNodeId: number };
}
const HINTS = new Set(['current-password', 'new-password', 'one-time-code']);
const SENSITIVE =
  '[type="password" i], [autocomplete~="current-password" i], [autocomplete~="new-password" i], [autocomplete~="one-time-code" i]';
/** What a page without either of them answers with one search. */
const SENSITIVE_OR_FRAME = `${SENSITIVE}, ${[...FRAMES].join(', ').toLowerCase()}`;
const CHANGED = 'withheld: related pages changed during sensitive field inspection; try again';
const MAX_NODES = 200_000;
const MAX_RECTS = 2048;

/** Names a node by its frame, its document and its number. A document that could not be named is the frame's. */
const nodeKey = (frame: string, document: string | undefined, node: number): string =>
  `${frame}:${document ?? ''}:${String(node)}`;

/** CDP snapshots flatten closed shadow roots and include native input values, without running page JavaScript. */
export class CaptureFields {
  private readonly nodes = new Set<string>();
  private readonly nativeNodes = new Set<string>();
  /** The documents that hold a native field with a value, and those fields. */
  private readonly holders = new Map<string, Set<string>>();
  private readonly searchable = new WeakSet<CDPSession>();
  private pending = Promise.resolve();
  private readonly frames: PageFrames;
  captureSessions(): Promise<readonly CDPSession[]> {
    return this.frameSessions();
  }

  constructor(
    private readonly page: Page,
    session: () => Promise<CDPSession>,
    private readonly contextValues: CaptureValues,
    private readonly protection: { mark(): void; held(): boolean },
    framesChanged: () => void,
    wait: (milliseconds: number) => Promise<void>,
  ) {
    this.frames = new PageFrames(page, session, framesChanged, wait);
  }

  isFrameListWhole(): Promise<boolean> {
    return this.frames.isListWhole();
  }

  rememberText(value: string): void {
    this.contextValues.remember(value);
    if (value) this.protection.mark();
  }

  /** Installed BEFORE the Vault writes: even a page that clears the field in its input listener is covered. */
  remember(facts: BrowserInputFacts, values: readonly BrowserInputValue[]): void {
    // A code split over boxes (one character each, two or more) is ONE value in the order of the write: a mask for each single
    // digit would turn every such digit, in every address and every text of the browser, into "[redacted]" for good. A single
    // one-character value, and any ordinary write, is remembered as it always was (fail closed).
    const split = values.length >= 2 && values.every(value => [...value.text].length === 1);
    if (split) this.rememberText(values.map(value => value.text).join(''));
    for (const value of values) {
      if (!split) this.rememberText(value.text);
      const field = facts.fields.find(field => field.fieldId === value.field);
      if (field !== undefined)
        this.nodes.add(nodeKey(field.ownerFrame ?? field.frameId, field.ownerLoader, field.backendNodeId));
    }
    if (values.some(value => value.text !== '')) {
      this.protection.mark();
    }
  }

  protectedInput(): boolean {
    return this.protection.held();
  }
  hasKnownNodes(): boolean {
    return this.nodes.size > 0;
  }

  /** Whether a page that is not known to hold a sensitive field has one. A frame that can not be asked refuses the answer. */
  async sensitiveNode(): Promise<boolean> {
    if (this.hasKnownNodes()) return true;
    const sessions = await this.frameSessions();
    const elements: FrameElement[] = [];
    for (const session of sessions) {
      if (!this.searchable.has(session)) {
        await session.send('DOM.enable');
        this.searchable.add(session);
      }
      const nodeIds = await this.elementsOf(session, SENSITIVE_OR_FRAME, async ({ searchId, count }) => {
        if (count === 0) return [];
        if (await this.elementsOf(session, SENSITIVE, async found => found.count > 0)) return undefined;
        return (await session.send('DOM.getSearchResults', { searchId, fromIndex: 0, toIndex: count })).nodeIds;
      });
      if (nodeIds === undefined) return true;
      elements.push(...nodeIds.map(nodeId => ({ session, node: { nodeId } })));
    }
    if (elements.length > 0) await this.allRead(await this.frames.reached(sessions), elements);
    return false;
  }

  /** Chromium's selector search includes closed shadow roots without serializing the entire DOM/layout. */
  private async elementsOf<T>(
    session: CDPSession,
    query: string,
    use: (found: { readonly searchId: string; readonly count: number }) => Promise<T>,
  ): Promise<T> {
    const search = await session.send('DOM.performSearch', { query, includeUserAgentShadowDOM: true });
    try {
      if (!Number.isInteger(search.resultCount) || search.resultCount < 0)
        throw new Error('sensitive node search incomplete');
      return await use({ searchId: search.searchId, count: search.resultCount });
    } finally {
      await session.send('DOM.discardSearchResults', { searchId: search.searchId });
    }
  }

  /** Every element that shows a document shows one of these frames, or what the page shows is not known. */
  private async allRead(read: ReadonlySet<string>, elements: readonly FrameElement[]): Promise<void> {
    await Promise.all(
      elements.map(async ({ session, node }) => {
        const { frameId } = (
          await session.send('DOM.describeNode', node).catch(() => {
            throw new Error(FRAME_UNREAD);
          })
        ).node;
        if (frameId !== undefined && !read.has(frameId)) throw new Error(FRAME_UNREAD);
      }),
    );
  }

  scan(): Promise<CaptureScan> {
    const work = this.pending.then(() => this.read());
    this.pending = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  private async frameSessions(): Promise<CDPSession[]> {
    if (this.page.isClosed()) throw new Error('a related page closed during sensitive field inspection');
    return await this.frames.sessions();
  }

  private async read(): Promise<CaptureScan> {
    const sessions = await this.frameSessions();
    const main = sessions[0];
    const rects: CaptureRect[] = [];
    const textBoxes: { text: string; rect: CaptureRect; node: number }[] = [];
    const fieldNodes: number[] = [];
    const frameNodes: number[] = [];
    const laidFrames: number[] = [];
    /** The documents read, by their frames, and the elements whose document is not in the same answer. */
    const read = new Set<string>();
    const unread: FrameElement[] = [];
    const childTexts: string[] = [];
    /** The documents that are there. */
    const present = new Set<string>();
    let filled = false;
    let childSensitive = false;
    for (const session of sessions) {
      // Asked for before and after the snapshot, which is then of the documents both name.
      const [before, snapshot, after] = await Promise.all([
        session.send('Page.getFrameTree'),
        session.send('DOMSnapshot.captureSnapshot', { computedStyles: [] }),
        session.send('Page.getFrameTree'),
      ]);
      const documents = documentsIn(before.frameTree);
      const later = documentsIn(after.frameTree);
      for (const [frame, document] of later) {
        if (documents.has(frame) && documents.get(frame) !== document) throw new Error(CHANGED);
        present.add(`${frame}:${document ?? ''}`);
      }
      const strings = snapshot.strings;
      const word = (index: number | undefined): string => {
        if (index === -1) return ''; // CDP's empty-string sentinel.
        const value = index === undefined ? undefined : strings[index];
        if (value === undefined) throw new Error('a browser field snapshot is incomplete');
        return value;
      };
      let count = 0;
      for (const document of snapshot.documents) {
        const nodes = document.nodes;
        const layout = new Map(document.layout.nodeIndex.map((node, index) => [node, document.layout.bounds[index]]));
        count += nodes.backendNodeId?.length ?? 0;
        if (count > MAX_NODES) throw new Error('this page is too large to check for sensitive fields');
        const frameId = word(document.frameId);
        // A frame that came during the look.
        if (!documents.has(frameId) && later.has(frameId)) throw new Error(CHANGED);
        read.add(frameId);
        const shown = new Set(nodes.contentDocumentIndex?.index ?? []);
        const inputs = new Map<number, string>();
        if (nodes.inputValue !== undefined)
          for (const [at, node] of nodes.inputValue.index.entries()) inputs.set(node, word(nodes.inputValue.value[at]));
        if (nodes.textValue !== undefined)
          for (const [at, node] of nodes.textValue.index.entries()) inputs.set(node, word(nodes.textValue.value[at]));
        for (const [at, nodeId] of (nodes.backendNodeId ?? []).entries()) {
          const attributes = nodes.attributes?.[at] ?? [];
          const attrs = new Map<string, string>();
          for (let i = 0; i < attributes.length; i += 2)
            attrs.set(word(attributes[i]).toLowerCase(), word(attributes[i + 1]));
          const key = nodeKey(frameId, documents.get(frameId), nodeId);
          const own = session === main && document === snapshot.documents[0];
          if (FRAMES.has(word(nodes.nodeName?.[at]).toUpperCase())) {
            if (!shown.has(at)) unread.push({ session, node: { backendNodeId: nodeId } });
            if (own) frameNodes.push(nodeId);
            if (own && layout.has(at)) laidFrames.push(nodeId);
          }
          const value = inputs.get(at) ?? '';
          /** Kept with its place, and compared with the known values only once every page is read: another page may hold them. */
          const shows = (text: string): void => {
            const box = layout.get(at);
            if (text === '' || box === undefined) return;
            if (!own) {
              childTexts.push(text);
              return;
            }
            const [x, y, w, h] = box;
            if (x === undefined || y === undefined || w === undefined || h === undefined || !box.every(Number.isFinite))
              throw new Error('a private text box could not be measured');
            textBoxes.push({
              text,
              node: nodeId,
              rect: { x: x - (document.scrollOffsetX ?? 0), y: y - (document.scrollOffsetY ?? 0), w, h },
            });
          };
          shows(word(nodes.nodeValue?.[at]));
          const native =
            this.nativeNodes.has(key) ||
            attrs.get('type')?.toLowerCase() === 'password' ||
            (attrs.get('autocomplete') ?? '')
              .toLowerCase()
              .split(/\s+/u)
              .some(hint => HINTS.has(hint));
          const isKnown = this.nodes.has(key) || this.nodes.has(nodeKey(frameId, undefined, nodeId));
          if (!native && !isKnown && !(value !== '' && this.contextValues.text(value) !== value)) {
            // An ordinary field so far. The value it shows may be one a page still being read turns out to hold.
            shows(value);
            continue;
          }
          this.nodes.add(key);
          if (native) {
            this.nativeNodes.add(key);
            this.contextValues.observe(key, value);
            const holder = `${frameId}:${documents.get(frameId) ?? ''}`;
            this.holders.set(holder, (this.holders.get(holder) ?? new Set()).add(key));
            if (value) this.protection.mark();
          }
          if (value !== '') filled = true;
          if (own) fieldNodes.push(nodeId);
          // Mask a whole child frame. Its transform, borders and nested frames cannot leave a sliver of a field exposed. An empty field that is
          // not drawn shows nothing, and masks no frame.
          if (!own) {
            if (value !== '' || layout.has(at)) childSensitive = true;
            continue;
          }
          if (layout.has(at)) rects.push(await boxOf(session, nodeId));
        }
      }
    }
    await this.allRead(read, unread);
    for (const [holder, fields] of this.holders) {
      if (present.has(holder) || (holder.endsWith(':') && read.has(holder.slice(0, -1)))) continue;
      for (const field of fields) this.contextValues.outlive(field);
      this.holders.delete(holder);
    }
    const childRects: CaptureRect[] = [];
    if (main !== undefined && (childSensitive || childTexts.length > 0))
      for (const node of laidFrames) childRects.push(await boxOf(main, node));
    const values = this.contextValues;
    const echoes = () => textBoxes.filter(box => values.text(box.text) !== box.text);
    const framed = () => childSensitive || childTexts.some(text => values.text(text) !== text);
    return {
      filled,
      get hides() {
        return [...fieldNodes, ...echoes().map(box => box.node), ...(framed() ? frameNodes : [])];
      },
      // Resolve echoes only AFTER every related page has contributed its native values.
      get rects() {
        const masked = [...rects, ...echoes().map(box => box.rect), ...(framed() ? childRects : [])];
        if (masked.length > MAX_RECTS) throw new Error('this page has too many sensitive fields to capture');
        return masked;
      },
    };
  }
}

async function boxOf(session: CDPSession, backendNodeId: number): Promise<CaptureRect> {
  const { model } = await session.send('DOM.getBoxModel', { backendNodeId }).catch(() => {
    throw new Error('a field or frame left the page while it was measured; try again');
  });
  return rectOf(model.border);
}

function rectOf(points: readonly number[]): CaptureRect {
  if (points.length !== 8 || !points.every(Number.isFinite)) throw new Error('a sensitive field has no measurable box');
  const xs = points.filter((_, index) => index % 2 === 0);
  const ys = points.filter((_, index) => index % 2 !== 0);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}
