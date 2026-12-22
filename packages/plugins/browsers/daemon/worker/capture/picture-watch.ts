import type { CDPSession } from 'playwright-core';
import { InsertedBlocks, type InsertedNode, secretAttribute } from './inserted-blocks.ts';

/** One session's events: from the first picture on they are heard, and only judged while a picture is taken. */
interface Heard {
  readonly blocks: InsertedBlocks;
  /** Elements came that Chrome has not yet been asked about: a change inside them would not be told. */
  stale: boolean;
}

/** Tells whether a sensitive field, or text that holds a known value, came into a page while its picture was taken. Other changes are nothing to it. */
export class PictureWatch {
  private readonly heard = new Map<CDPSession, Heard>();
  private readonly reads = new Set<Promise<void>>();
  private taking = false;
  private refused = false;

  constructor(private readonly known: (text: string) => boolean) {}

  /** From here on the changes of these documents are judged. */
  async begin(sessions: readonly CDPSession[]): Promise<void> {
    this.taking = true;
    for (const session of sessions) await this.listen(session);
    this.refused = false;
  }

  /** Chrome sends the changes of a document before its answer to a later command: after these answers, all of them were judged. */
  async clean(): Promise<boolean> {
    await Promise.all([...this.heard.keys()].map(async session => await session.send('Page.getFrameTree')));
    await Promise.all(this.reads);
    return !this.refused;
  }

  end(): void {
    this.taking = false;
  }

  private readonly refuse = (): void => {
    this.refused = true;
  };

  private readonly text = (value: string | undefined): void => {
    if (this.taking && value !== undefined && value !== '' && this.known(value)) this.refuse();
  };

  private readonly texts = (node: InsertedNode): void => {
    this.text(node.nodeValue);
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) this.texts(child);
  };

  private async listen(session: CDPSession): Promise<void> {
    let heard = this.heard.get(session);
    if (heard === undefined) {
      const blocks = new InsertedBlocks({
        session,
        secretSeen: this.refuse,
        unknown: this.refuse,
        needless: () => !this.taking,
        reads: this.reads,
        read: this.texts,
      });
      const own: Heard = { blocks, stale: true };
      heard = own;
      this.heard.set(session, own);
      const came = (node: InsertedNode): void => {
        own.stale = own.stale || (node.nodeType !== 3 && node.nodeType !== 8);
        this.texts(node);
        blocks.added(node);
      };
      session.on('DOM.documentUpdated', () => {
        own.stale = true;
        blocks.forget();
      });
      session.on('DOM.childNodeInserted', ({ node }) => came(node));
      session.on('DOM.shadowRootPushed', ({ root }) => came(root));
      session.on('DOM.setChildNodes', ({ nodes }) => {
        for (const node of nodes) blocks.added(node);
      });
      session.on('DOM.childNodeCountUpdated', ({ nodeId, childNodeCount }) => {
        own.stale = true;
        blocks.grew(nodeId, childNodeCount);
      });
      session.on('DOM.childNodeRemoved', ({ nodeId }) => blocks.removed(nodeId));
      session.on('DOM.characterDataModified', ({ characterData }) => this.text(characterData));
      session.on('DOM.attributeModified', ({ name, value }) => {
        if (secretAttribute(name, value)) this.refuse();
      });
      session.on('close', () => this.heard.delete(session));
    }
    if (!heard.stale) return;
    heard.stale = false;
    await session.send('DOM.enable');
    await session.send('DOM.getDocument', { depth: -1, pierce: true });
    heard.blocks.forget();
  }
}
