import type { CDPSession } from 'playwright-core';
import { InsertedBlocks, secretAttribute } from './inserted-blocks.ts';

/** A later clean DOM cannot authorize pixels rendered before the preceding clean scan. */
export class CaptureFrameWindow {
  constructor(private readonly now: () => number) {}

  private epoch = 0;
  private cleanAt: number | undefined;
  private readonly watched = new WeakSet<CDPSession>();
  private readonly ready = new WeakMap<CDPSession, Promise<void>>();
  private readonly blocks = new WeakMap<CDPSession, InsertedBlocks>();
  /** Reads of inserted blocks that have not answered yet. */
  private readonly reads = new Set<Promise<void>>();
  private asleep = false;
  private looked = false;

  invalidate(): void {
    this.looked = false;
    this.grown();
  }

  /** An element came: the clean interval ends, but the rest of the page was looked at and what came is read by itself. */
  private grown(): void {
    this.epoch++;
    this.cleanAt = undefined;
  }

  /** Whether this document was looked at and found clean, and nothing since made that doubtful (a new document, an input, a field that changed). */
  known(): boolean {
    return this.looked;
  }

  /**
   * Every block the page had inserted by now has been read, so `secretSeen` was told of any field in one. A block that could no longer be
   * read, or another change meanwhile, refuses the picture that waited for it.
   */
  async settled(): Promise<void> {
    if (this.reads.size === 0) return;
    const epoch = this.epoch;
    await Promise.all(this.reads);
    if (this.epoch !== epoch) throw new Error('the page changed while an inserted block was inspected');
  }

  /** No viewer is left: inserted blocks are neither read nor kept until {@link wake}. Changes still end the clean interval. */
  sleep(): void {
    this.asleep = true;
    this.invalidate();
  }
  wake(): void {
    this.asleep = false;
  }

  /**
   * `secretSeen` is told when an element BECOMES a password or code field, or one is put in, also nested in a block: a field that is one for
   * less than a drawn frame can be gone before a scan looks, and only these events say so. What they still miss is listed at
   * {@link InsertedBlocks}. Nothing is read once `guarded` says the context is drawn from the guard's own pictures.
   */
  async watch(session: CDPSession, secretSeen: () => void, guarded: () => boolean): Promise<void> {
    if (!this.watched.has(session)) {
      this.watched.add(session);
      const treeChanged = () => {
        this.ready.delete(session);
        this.grown();
      };
      const blocks = new InsertedBlocks({
        session,
        secretSeen,
        unknown: () => this.invalidate(),
        needless: () => this.asleep || guarded(),
        reads: this.reads,
      });
      this.blocks.set(session, blocks);
      session.on('DOM.documentUpdated', () => {
        blocks.forget();
        treeChanged();
        this.invalidate();
      });
      session.on('DOM.childNodeInserted', ({ node }) => {
        // Text/title animation cannot introduce a sensitive field. New element subtrees can, and
        // must be subscribed before the next clean scan. A removal cannot introduce a field;
        // its insertion/type/autocomplete change has already invalidated the earlier scan.
        if (node.nodeType === 3 || node.nodeType === 8) return;
        blocks.added(node);
        treeChanged();
      });
      session.on('DOM.childNodeCountUpdated', ({ nodeId, childNodeCount }) => {
        blocks.grew(nodeId, childNodeCount);
        treeChanged();
      });
      session.on('DOM.childNodeRemoved', ({ nodeId }) => blocks.removed(nodeId));
      // Chrome tells of a block's children by itself when it has to name one of them: no change of the page, but from here on they have ids.
      session.on('DOM.setChildNodes', ({ nodes }) => {
        for (const node of nodes) blocks.added(node);
      });
      session.on('DOM.shadowRootPushed', ({ root }) => {
        blocks.added(root);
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
        this.blocks.get(session)?.forget();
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
    this.looked = true;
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
