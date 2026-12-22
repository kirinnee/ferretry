import type { CDPSession } from 'playwright-core';

const SECRET_HINTS = ['current-password', 'new-password', 'one-time-code'];
/** The same fields the scan's selector finds: an attribute that makes any element a password or code field. */
const secretAttribute = (name: string, value: string): boolean =>
  (name.toLowerCase() === 'type' && value.toLowerCase() === 'password') ||
  (name.toLowerCase() === 'autocomplete' &&
    value
      .toLowerCase()
      .split(/\s+/u)
      .some(hint => SECRET_HINTS.includes(hint)));

interface InsertedNode {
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
/** The page itself went away, which is no sign of a field: whatever it drew is withheld by the change of page. */
const pageGone = (error: unknown): boolean => /closed|navigated|detached|crashed/iu.test(String(error));

/** A later clean DOM cannot authorize pixels rendered before the preceding clean scan. */
export class CaptureFrameWindow {
  constructor(private readonly now: () => number) {}

  private epoch = 0;
  private cleanAt: number | undefined;
  private readonly watched = new WeakSet<CDPSession>();
  private readonly ready = new WeakMap<CDPSession, Promise<void>>();
  private readonly inserted = new WeakMap<CDPSession, Map<number, number>>();
  /** Looks into inserted blocks that have not answered yet. */
  private readonly looks = new Set<Promise<void>>();

  invalidate(): void {
    this.epoch++;
    this.cleanAt = undefined;
  }

  /** Every block the page had inserted by now has been looked into, so `secretSeen` was told of any field in one. */
  async settled(): Promise<void> {
    await Promise.all(this.looks);
  }

  /**
   * Looks into an inserted block at once. Chrome still describes a block the page has REMOVED again, so a harmless one is cleared for what
   * it was, however short it lived (measured on 154 and 156: 7,200 looks at blocks gone within a task, none failed). A look that fails
   * while the page is still there cannot clear the block: that counts as a field.
   */
  private lookInto(
    session: CDPSession,
    node: Pick<InsertedNode, 'nodeId' | 'backendNodeId' | 'childNodeCount'>,
    secretSeen: () => void,
  ): void {
    const { nodeId, backendNodeId } = node;
    const look = session
      .send('DOM.describeNode', {
        ...(backendNodeId === undefined ? { nodeId } : { backendNodeId }),
        depth: -1,
        pierce: true,
      })
      .then(
        ({ node: found }) => {
          if (holdsSecretField(found)) secretSeen();
          // Emptied before the look: what it held is unknown, so no picture from before this moment may count as inspected.
          else if ((found.childNodeCount ?? 0) < (node.childNodeCount ?? 0)) this.invalidate();
        },
        (error: unknown) => {
          if (pageGone(error)) this.invalidate();
          else secretSeen();
        },
      )
      .finally(() => this.looks.delete(look));
    this.looks.add(look);
  }

  /**
   * `secretSeen` is told the moment an element BECOMES a password or code field, ahead of any picture of it: a field that is one for less
   * than a drawn frame is gone before a scan can look, and only this event ever says so.
   */
  async watch(session: CDPSession, secretSeen: () => void): Promise<void> {
    if (!this.watched.has(session)) {
      this.watched.add(session);
      const treeChanged = () => {
        this.ready.delete(session);
        this.invalidate();
      };
      // The blocks inserted since the last subscription, by the id Chrome's events use: only for these does it announce a new child as a count.
      const inserted = new Map<number, number>();
      const remember = (node: InsertedNode): void => {
        if (node.nodeId !== undefined && node.backendNodeId !== undefined)
          inserted.set(node.nodeId, node.backendNodeId);
        for (const part of partsOf(node)) remember(part);
      };
      this.inserted.set(session, inserted);
      session.on('DOM.documentUpdated', treeChanged);
      session.on('DOM.childNodeInserted', ({ node }) => {
        // Text/title animation cannot introduce a sensitive field. New element subtrees can, and
        // must be subscribed before the next clean scan. A removal cannot introduce a field;
        // its insertion/type/autocomplete change has already invalidated the earlier scan.
        if (node.nodeType === 3 || node.nodeType === 8) return;
        remember(node);
        if (holdsSecretField(node)) secretSeen();
        else if (saysLess(node)) this.lookInto(session, node, secretSeen);
        treeChanged();
      });
      session.on('DOM.childNodeCountUpdated', ({ nodeId, childNodeCount }) => {
        if (childNodeCount > 0)
          this.lookInto(session, { nodeId, backendNodeId: inserted.get(nodeId), childNodeCount }, secretSeen);
        treeChanged();
      });
      session.on('DOM.shadowRootPushed', ({ root }) => {
        remember(root);
        if (saysLess(root)) this.lookInto(session, root, secretSeen);
        treeChanged();
      });
      session.on('DOM.shadowRootPopped', treeChanged);
      const attributeChanged = ({ name, value }: { name: string; value?: string }) => {
        if (value !== undefined && secretAttribute(name, value)) secretSeen();
        if (['type', 'autocomplete'].includes(name.toLowerCase())) this.invalidate();
      };
      session.on('DOM.attributeModified', attributeChanged);
      session.on('DOM.attributeRemoved', attributeChanged);
    }
    let ready = this.ready.get(session);
    if (!ready) {
      ready = (async () => {
        await session.send('DOM.enable');
        // Subscribe to field/tree mutations, including closed roots. Searches alone do not subscribe
        // to attribute events, and would miss a scripted password/type flip between two clean scans.
        await session.send('DOM.getDocument', { depth: -1, pierce: true });
        this.inserted.get(session)?.clear();
      })();
      this.ready.set(session, ready);
    }
    await ready;
  }

  async prime(scan: () => Promise<void>): Promise<{ before: number | undefined; completedAt: number }> {
    const epoch = this.epoch;
    const before = this.cleanAt;
    this.cleanAt = undefined;
    await scan();
    if (this.epoch !== epoch) throw new Error('browser context changed during frame inspection');
    // CDP timestamps are wall-clock seconds. Round completion UP so millisecond truncation cannot
    // authorize a frame rendered just before this scan completed.
    const completedAt = (this.now() + 1) / 1000;
    // Retain the start of the uninterrupted clean interval. Chrome can deliver a frame rendered
    // before the immediately preceding receipt scan; an earlier clean scan still brackets it.
    this.cleanAt = before ?? completedAt;
    return { before, completedAt };
  }

  /** `lead` is how much later than its drawing the frame may be stamped (ms): the clean scan before it must be older than that too. */
  async check(renderedAt: unknown, scan: () => Promise<void>, lead = 0): Promise<void> {
    const { before, completedAt } = await this.prime(scan);
    if (
      before === undefined ||
      typeof renderedAt !== 'number' ||
      !Number.isFinite(renderedAt) ||
      renderedAt - lead / 1000 <= before ||
      renderedAt > completedAt
    )
      throw new Error('native frame has no clean inspection before its render timestamp');
  }
}
