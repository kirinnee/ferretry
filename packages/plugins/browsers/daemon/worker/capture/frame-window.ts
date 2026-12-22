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
  readonly attributes?: readonly string[];
  readonly children?: readonly InsertedNode[];
  readonly shadowRoots?: readonly InsertedNode[];
}
const holdsSecretField = (node: InsertedNode): boolean =>
  (node.attributes ?? []).some((name, at, all) => at % 2 === 0 && secretAttribute(name, all[at + 1] ?? '')) ||
  [...(node.children ?? []), ...(node.shadowRoots ?? [])].some(holdsSecretField);

/** A later clean DOM cannot authorize pixels rendered before the preceding clean scan. */
export class CaptureFrameWindow {
  constructor(private readonly now: () => number) {}

  private epoch = 0;
  private cleanAt: number | undefined;
  private readonly watched = new WeakSet<CDPSession>();
  private readonly ready = new WeakMap<CDPSession, Promise<void>>();

  invalidate(): void {
    this.epoch++;
    this.cleanAt = undefined;
  }

  /**
   * `secretSeen` is told when an element BECOMES a password or code field, or one is put in directly: a field that is one for less than a
   * drawn frame can be gone before a scan looks. KNOWN GAP: Chrome reports an inserted block without its children, so a field NESTED in one
   * that is gone again before a scan is only covered by the frame's date (`check`), which is a margin, not a proof.
   */
  async watch(session: CDPSession, secretSeen: () => void): Promise<void> {
    if (!this.watched.has(session)) {
      this.watched.add(session);
      const treeChanged = () => {
        this.ready.delete(session);
        this.invalidate();
      };
      session.on('DOM.documentUpdated', treeChanged);
      session.on('DOM.childNodeInserted', ({ node }) => {
        // Text/title animation cannot introduce a sensitive field. New element subtrees can, and
        // must be subscribed before the next clean scan. A removal cannot introduce a field;
        // its insertion/type/autocomplete change has already invalidated the earlier scan.
        if (node.nodeType === 3 || node.nodeType === 8) return;
        if (holdsSecretField(node)) secretSeen();
        treeChanged();
      });
      session.on('DOM.shadowRootPushed', treeChanged);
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
