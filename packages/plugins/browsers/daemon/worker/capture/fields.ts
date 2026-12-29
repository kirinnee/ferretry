import type { CDPSession, Page } from 'playwright-core';
import type { BrowserInputFacts, BrowserInputValue } from '../../target/lib/contracts.ts';
import { boxText } from './box-text.ts';
import { documentsIn, PageFrames } from './frames.ts';
import { SECRET_FIELDS, hiddenKind } from './hints.ts';
import {
  holdsFigures,
  isCardNumber,
  isCardNumberBegun,
  isCodeIn,
  pageLabels,
  type PageElements,
} from './plain-boxes.ts';
import { WorkerRefused } from '../refusals.ts';
import type { CaptureValues } from './values.ts';

export interface CaptureRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
/** What of a page is covered: the elements, and the places they are painted at. */
export interface CaptureCover {
  readonly hides: readonly number[];
  readonly rects: readonly CaptureRect[];
}

/** The cover is for a ferret; `person` is the one of the live view, where a card field is seen. */
export interface CaptureScan extends CaptureCover {
  readonly person: CaptureCover;
  readonly rects: readonly CaptureRect[];
  readonly filled: boolean;
  /** A value that is hidden stands on the page, in a field, as text or in a frame. */
  readonly holds: boolean;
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
/** What a page without either of them answers with one search. */
const SENSITIVE_OR_FRAME = `${SECRET_FIELDS}, ${[...FRAMES].join(', ').toLowerCase()}`;
const MAX_NODES = 200_000;
const MAX_RECTS = 2048;

/** Names a node by its frame, its document and its number. A document that could not be named is the frame's. */
const nodeKey = (frame: string, document: string | undefined, node: number): string =>
  `${frame}:${document ?? ''}:${String(node)}`;

/** CDP snapshots flatten closed shadow roots and include native input values, without running page JavaScript. */
export class CaptureFields {
  private readonly nodes = new Set<string>();
  private readonly nativeNodes = new Set<string>();
  /** The fields hidden from ferrets alone. None of them is a password's or a code's by its hint, or was filled by Ferretry. */
  private readonly cards = new Map<string, 'card' | 'date' | 'code'>();
  /** Those of them the page says nothing of: found by the value, and let go when it is another kind of value. */
  private readonly guessed = new Set<string>();
  /** A person typed figures into this document. */
  private figures = false;
  /** The documents that hold a native field with a value, and those fields. */
  private readonly holders = new Map<string, Set<string>>();
  /** What stands in the hidden fields of this page, as the last look found it and the one before: a page is read between two looks. */
  private standing: readonly [ReadonlySet<string>, ReadonlySet<string>] = [new Set(), new Set()];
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

  /** A person types figures here: a box that is called a code may come to hold one, and a card's number begins somewhere. */
  figuresTyped(): void {
    this.figures = true;
  }

  documentReplaced(): void {
    this.figures = false;
  }

  rememberText(value: string): void {
    this.contextValues.remember(value);
    this.contextValues.secrets.remember(value);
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
      if (field === undefined) continue;
      const frame = field.ownerFrame ?? field.frameId;
      this.nodes.add(nodeKey(frame, field.ownerLoader, field.backendNodeId));
      // What Ferretry filled is hidden from everybody, also in a card field.
      for (const key of [...this.cards.keys()])
        if (key.startsWith(`${frame}:`) && key.endsWith(`:${String(field.backendNodeId)}`)) this.letGo(key);
    }
    if (values.some(value => value.text !== '')) {
      this.protection.mark();
    }
  }

  /** No card field any more. Whether it is hidden all the same is for what else is known of it. A guessed code was one only while it stood there. */
  private letGo(key: string): void {
    const card = this.cards.get(key);
    if (card === undefined) return;
    if (card === 'code') this.contextValues.forget(key);
    else this.contextValues.outlive(key);
    this.cards.delete(key);
    this.guessed.delete(key);
  }

  /** What a field without a hint holds, by its value and by what the page calls it. */
  private guess(
    value: string,
    attributes: ReadonlyMap<string, string>,
    label: () => string,
  ): 'card' | 'code' | undefined {
    if (isCardNumber(value)) return 'card';
    if (!this.figures) return undefined;
    if (isCardNumberBegun(value)) return 'card';
    return isCodeIn(value, [attributes.get('name'), attributes.get('id')], label) ? 'code' : undefined;
  }

  /** Whether this stands in a hidden field of the page, whatever its length. */
  standsInField(text: string): boolean {
    return this.standing.some(values => values.has(text));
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
        if (await this.elementsOf(session, SECRET_FIELDS, async found => found.count > 0)) return undefined;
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
            throw new WorkerRefused('frame-unread');
          })
        ).node;
        if (frameId !== undefined && !read.has(frameId)) throw new WorkerRefused('frame-unread');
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
    if (this.page.isClosed()) throw new WorkerRefused('page-changed');
    return await this.frames.sessions();
  }

  private async read(): Promise<CaptureScan> {
    const sessions = await this.frameSessions();
    const main = sessions[0];
    const rects: { readonly rect: CaptureRect; readonly isSecret: boolean }[] = [];
    const textBoxes: { text: string; rect: CaptureRect; node: number }[] = [];
    const fieldNodes: { readonly node: number; readonly isSecret: boolean }[] = [];
    const frameNodes: number[] = [];
    const laidFrames: number[] = [];
    /** The documents read, by their frames, and the elements whose document is not in the same answer. */
    const read = new Set<string>();
    const unread: FrameElement[] = [];
    const childTexts: string[] = [];
    const standing = new Set<string>();
    /** The documents that are there. */
    const present = new Set<string>();
    let filled = false;
    let childSensitive = false;
    let childSecret = false;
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
        if (documents.has(frame) && documents.get(frame) !== document) throw new WorkerRefused('page-changed');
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
        if (!documents.has(frameId) && later.has(frameId)) throw new WorkerRefused('page-changed');
        read.add(frameId);
        const shown = new Set(nodes.contentDocumentIndex?.index ?? []);
        const inputs = new Map<number, string>();
        if (nodes.inputValue !== undefined)
          for (const [at, node] of nodes.inputValue.index.entries()) inputs.set(node, word(nodes.inputValue.value[at]));
        if (nodes.textValue !== undefined)
          for (const [at, node] of nodes.textValue.index.entries()) inputs.set(node, word(nodes.textValue.value[at]));
        const attributesOf = (at: number): ReadonlyMap<string, string> => {
          const attributes = nodes.attributes?.[at] ?? [];
          const attrs = new Map<string, string>();
          for (let i = 0; i < attributes.length; i += 2)
            attrs.set(word(attributes[i]).toLowerCase(), word(attributes[i + 1]));
          return attrs;
        };
        const elements: PageElements = {
          count: nodes.backendNodeId?.length ?? 0,
          parent: at => nodes.parentIndex?.[at],
          tag: at => word(nodes.nodeName?.[at]),
          text: at => word(nodes.nodeValue?.[at]),
          attributes: attributesOf,
        };
        let labels: ((box: number) => string) | undefined;
        const labelOf = (at: number): string => {
          labels ??= pageLabels(elements);
          return labels(at);
        };
        for (const [at, nodeId] of (nodes.backendNodeId ?? []).entries()) {
          const attrs = attributesOf(at);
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
          const isKnown = this.nodes.has(key) || this.nodes.has(nodeKey(frameId, undefined, nodeId));
          const kind = hiddenKind(attrs.get('type'), attrs.get('autocomplete'));
          if (kind === 'secret' || isKnown || (this.guessed.has(key) && !holdsFigures(value))) this.letGo(key);
          if (!isKnown && kind !== 'secret') {
            if (kind !== undefined) {
              if (this.guessed.delete(key) || !this.cards.has(key)) this.cards.set(key, kind);
            } else if (
              inputs.has(at) &&
              (!this.cards.has(key) || this.guessed.has(key)) &&
              this.cards.get(key) !== 'card'
            ) {
              const guess = this.guess(value, attrs, () => labelOf(at));
              if (guess !== undefined) {
                this.guessed.add(key);
                this.cards.set(key, guess);
              }
            }
          }
          const card = this.cards.get(key);
          const native = kind === 'secret' || this.nativeNodes.has(key);
          const isEcho = (values: CaptureValues): boolean => !native && value !== '' && values.text(value) !== value;
          const isSecret = native || isKnown || isEcho(this.contextValues.secrets);
          if (!isSecret && card === undefined && !isEcho(this.contextValues)) {
            // An ordinary field so far. The value it shows may be one a page still being read turns out to hold.
            shows(value);
            continue;
          }
          if (isSecret) this.nodes.add(key);
          if (native || card !== undefined) {
            if (card !== 'date') this.contextValues.observe(key, value);
            const holder = `${frameId}:${documents.get(frameId) ?? ''}`;
            this.holders.set(holder, (this.holders.get(holder) ?? new Set()).add(key));
          }
          if (native) {
            this.nativeNodes.add(key);
            this.contextValues.secrets.observe(key, value);
            if (value) this.protection.mark();
          }
          if ((native || card !== undefined) && boxText(value) !== '') standing.add(boxText(value));
          if (value !== '') filled = true;
          // Nothing to hide yet, and whoever fills the form has to see it.
          else if (!isSecret) continue;
          if (own) fieldNodes.push({ node: nodeId, isSecret });
          // Mask a whole child frame. Its transform, borders and nested frames cannot leave a sliver of a field exposed. An empty field that is
          // not drawn shows nothing, and masks no frame.
          if (!own) {
            if (value === '' && !layout.has(at)) continue;
            childSensitive = true;
            if (isSecret) childSecret = true;
            continue;
          }
          if (layout.has(at)) rects.push({ rect: await boxOf(session, nodeId), isSecret });
        }
      }
    }
    await this.allRead(read, unread);
    this.standing = [standing, this.standing[0]];
    for (const [holder, fields] of this.holders) {
      if (present.has(holder) || (holder.endsWith(':') && read.has(holder.slice(0, -1)))) continue;
      for (const field of fields) {
        this.letGo(field);
        this.contextValues.outlive(field);
        this.contextValues.secrets.outlive(field);
      }
      this.holders.delete(holder);
    }
    const childRects: CaptureRect[] = [];
    if (main !== undefined && (childSensitive || childTexts.length > 0))
      for (const node of laidFrames) childRects.push(await boxOf(main, node));
    /** Echoes are looked for only AFTER every related page has contributed its native values. */
    const cover = (
      values: CaptureValues,
      isHidden: (field: { readonly isSecret: boolean }) => boolean,
      child: boolean,
    ) => {
      const echoes = () => textBoxes.filter(box => values.text(box.text) !== box.text);
      const framed = () => child || childTexts.some(text => values.text(text) !== text);
      return {
        echoes,
        get hides() {
          const nodes = fieldNodes.filter(isHidden).map(field => field.node);
          return [...nodes, ...echoes().map(box => box.node), ...(framed() ? frameNodes : [])];
        },
        get rects() {
          const boxes = rects.filter(isHidden).map(field => field.rect);
          const masked = [...boxes, ...echoes().map(box => box.rect), ...(framed() ? childRects : [])];
          if (masked.length > MAX_RECTS) throw new Error('this page has too many sensitive fields to capture');
          return masked;
        },
      };
    };
    const values = this.contextValues;
    const all = cover(values, () => true, childSensitive);
    return {
      filled,
      get holds() {
        return filled || all.echoes().length > 0 || childTexts.some(text => values.text(text) !== text);
      },
      get hides() {
        return all.hides;
      },
      get rects() {
        return all.rects;
      },
      person: cover(values.secrets, field => field.isSecret, childSecret),
    };
  }
}

async function boxOf(session: CDPSession, backendNodeId: number): Promise<CaptureRect> {
  const { model } = await session.send('DOM.getBoxModel', { backendNodeId }).catch(() => {
    throw new WorkerRefused('page-changed');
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
