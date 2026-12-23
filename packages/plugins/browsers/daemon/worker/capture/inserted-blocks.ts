import type { CDPSession } from 'playwright-core';

const SECRET_HINTS = ['current-password', 'new-password', 'one-time-code'];
/** The same fields the scan's selector finds: an attribute that makes any element a password or code field. */
export const secretAttribute = (name: string, value: string): boolean =>
  (name.toLowerCase() === 'type' && value.toLowerCase() === 'password') ||
  (name.toLowerCase() === 'autocomplete' &&
    value
      .toLowerCase()
      .split(/\s+/u)
      .some(hint => SECRET_HINTS.includes(hint)));

export interface InsertedNode {
  readonly nodeType?: number;
  readonly nodeValue?: string;
  readonly nodeId?: number;
  readonly backendNodeId?: number;
  readonly childNodeCount?: number;
  readonly attributes?: readonly string[];
  readonly children?: readonly InsertedNode[];
  readonly shadowRoots?: readonly InsertedNode[];
  readonly contentDocument?: InsertedNode;
}
const partsOf = (node: InsertedNode): readonly InsertedNode[] => [
  ...(node.children ?? []),
  ...(node.shadowRoots ?? []),
  ...(node.contentDocument === undefined ? [] : [node.contentDocument]),
];
const holdsSecretField = (node: InsertedNode): boolean =>
  (node.attributes ?? []).some((name, at, all) => at % 2 === 0 && secretAttribute(name, all[at + 1] ?? '')) ||
  partsOf(node).some(holdsSecretField);
/** The event of an inserted element says how many children it has, never what they are. */
const saysLess = (node: InsertedNode): boolean =>
  ((node.childNodeCount ?? 0) > 0 && node.children === undefined) || partsOf(node).some(saysLess);

/** The page went away, or Chrome has already freed the removed node. Neither is a sign of a field, and neither clears one. */
export const nodeGone = (error: unknown): boolean =>
  /closed|navigated|detached|crashed|no node|could not find node/iu.test(String(error));

export interface InsertedBlocksPorts {
  readonly session: CDPSession;
  /** A password or code field was in a block. */
  readonly secretSeen: () => void;
  /** What a block held can no longer be known: no picture from before this moment may count as inspected. */
  readonly unknown: () => void;
  /** Nobody asks for this context's native pictures (it is guarded for good, or no viewer is left): nothing is read or kept. */
  readonly needless: () => boolean;
  /** Where every read that has not answered yet is waited for. */
  readonly reads: Set<Promise<void>>;
  /** What a read found, for whoever looks for more than fields. */
  readonly read?: (node: InsertedNode) => void;
}

/**
 * WHAT A PAGE PUT IN, OF ONE CDP SESSION. Chrome announces an inserted element with the NUMBER of its children, never the children, so a
 * password field nested in a block (or a frame, or a shadow root) that is gone again before a scan is told by no event. Each block is
 * therefore read at once. Chrome still describes a block the page has REMOVED, so a harmless one is cleared for what it was, however short
 * it lived (measured on 154 and 156: 7,200 reads of blocks gone within a task, none failed).
 *
 * KNOWN REST, covered only by the date of the frame (`CaptureFrameWindow.check`), which is a margin and not a proof:
 *   - a block emptied, or freed by Chrome, before its read answers;
 *   - what is put into, or a type changed in, a DEEPER element of a new block after its read and before the next scan subscribes to it;
 *   - a frame in a block that is already removed: its document is gone from the answer;
 *   - a field in a new out-of-process frame before the scan that first listens to that frame;
 *   - a field nested in a block that came and went while nobody watched the page.
 */
export class InsertedBlocks {
  /** The elements Chrome told of since the last subscription, by the id its events use, with the ids of the parts told of with them. */
  private readonly known = new Map<number, { readonly backendNodeId?: number; readonly parts: readonly number[] }>();
  /** Blocks being read: `most` children seen by an event, and whether one more read is already due. */
  private readonly reading = new Map<string, { most: number; due: boolean; last: Promise<void> }>();

  constructor(private readonly ports: InsertedBlocksPorts) {}

  added(node: InsertedNode): void {
    // Before anything else: what the event itself says costs no read, whoever watches
    if (holdsSecretField(node)) this.ports.secretSeen();
    if (this.ports.needless()) return;
    this.remember(node);
    if (saysLess(node)) this.read(node.nodeId, node.backendNodeId, node.childNodeCount ?? 0);
  }

  /** A block whose children Chrome does not tell of has another number of them. */
  grew(nodeId: number, childNodeCount: number): void {
    if (childNodeCount > 0 && !this.ports.needless())
      this.read(nodeId, this.known.get(nodeId)?.backendNodeId, childNodeCount);
  }

  removed(nodeId: number): void {
    const parts = this.known.get(nodeId)?.parts ?? [];
    this.known.delete(nodeId);
    for (const part of parts) this.removed(part);
  }

  /** Every element is subscribed to from here on, or nobody listens any more. */
  forget(): void {
    this.known.clear();
  }

  private remember(node: InsertedNode): void {
    if (node.nodeId === undefined) return;
    const parts = partsOf(node);
    this.known.set(node.nodeId, {
      ...(node.backendNodeId === undefined ? {} : { backendNodeId: node.backendNodeId }),
      parts: parts.flatMap(part => (part.nodeId === undefined ? [] : [part.nodeId])),
    });
    for (const part of parts) this.remember(part);
  }

  /** One read of a block at a time, and one more for whatever events came during it: a list filled in a loop is not read once per row. */
  private read(nodeId: number | undefined, backendNodeId: number | undefined, childNodeCount: number): void {
    const key = backendNodeId === undefined ? `node ${String(nodeId)}` : `backend ${String(backendNodeId)}`;
    const block = this.reading.get(key) ?? { most: 0, due: false, last: Promise.resolve() };
    this.reading.set(key, block);
    block.most = Math.max(block.most, childNodeCount);
    if (block.due) return;
    block.due = true;
    const read = block.last
      .then(async () => {
        block.due = false;
        if (this.ports.needless()) return;
        await this.describe({ ...(backendNodeId === undefined ? { nodeId } : { backendNodeId }) }, block);
      })
      .finally(() => {
        this.ports.reads.delete(read);
        if (block.last === read) this.reading.delete(key);
      });
    block.last = read;
    this.ports.reads.add(read);
  }

  private async describe(
    named: { readonly nodeId?: number; readonly backendNodeId?: number },
    block: { readonly most: number },
  ): Promise<void> {
    try {
      const { node } = await this.ports.session.send('DOM.describeNode', { ...named, depth: -1, pierce: true });
      this.ports.read?.(node);
      if (holdsSecretField(node)) this.ports.secretSeen();
      // Emptied before the read: what it held is unknown.
      else if ((node.childNodeCount ?? 0) < block.most) this.ports.unknown();
    } catch (error) {
      if (nodeGone(error)) this.ports.unknown();
      // A read that fails for any other reason cannot clear the block: that counts as a field.
      else this.ports.secretSeen();
    }
  }
}
