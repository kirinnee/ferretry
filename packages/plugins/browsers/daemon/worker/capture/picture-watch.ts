import type { CDPSession } from 'playwright-core';
import { InsertedBlocks, type InsertedNode, nodeGone, secretAttribute } from './inserted-blocks.ts';

/** One session's events: from the first picture on they are heard, and only judged while a picture is taken. */
interface Heard {
  readonly blocks: InsertedBlocks;
  /** Chrome tells every change of the document once this is done. None: elements came whose own changes it would not tell yet. */
  told: Promise<void> | undefined;
}

/** How much text may come into a page during one picture and still be judged. */
const MAX_TEXT = 4_194_304;

/** Tells whether a sensitive field, or text that holds a known value, came into a page while its picture was taken. Other changes are nothing to it. */
export class PictureWatch {
  private readonly heard = new Map<CDPSession, Heard>();
  private readonly reads = new Set<Promise<void>>();
  /** The picture being taken. One that ran out of time may still end, long after the next one began. */
  private latest = 0;
  private taking = false;
  private refused = false;
  /** What came and held no known value then: a value typed meanwhile is only known once the pages are read again. */
  private readonly came = new Set<string>();
  private size = 0;

  constructor(private readonly known: (text: string) => boolean) {}

  /** From here on the changes of these documents are judged. Answers the picture's number. */
  async begin(sessions: readonly CDPSession[]): Promise<number> {
    const picture = ++this.latest;
    this.taking = true;
    try {
      for (const session of sessions) await this.listen(session);
    } catch (error) {
      this.end(picture);
      throw error;
    }
    if (picture === this.latest) {
      this.refused = false;
      this.forget();
    }
    return picture;
  }

  /** Chrome sends the changes of a document before its answer to a later command: after these answers, all of them were judged. */
  async clean(picture: number): Promise<boolean> {
    await Promise.all([...this.heard.keys()].map(async session => await session.send('Page.getFrameTree')));
    await Promise.all(this.reads);
    return picture === this.latest && !this.refused && ![...this.came].some(this.known);
  }

  end(picture: number): void {
    if (picture !== this.latest) return;
    this.taking = false;
    this.forget();
  }

  private forget(): void {
    this.came.clear();
    this.size = 0;
  }

  private readonly refuse = (): void => {
    this.refused = true;
  };

  private readonly text = (value: string | undefined): void => {
    if (!this.taking || this.refused || value === undefined || value === '' || this.came.has(value)) return;
    this.size += value.length;
    if (this.size > MAX_TEXT || this.known(value)) this.refuse();
    else this.came.add(value);
  };

  private readonly texts = (node: InsertedNode): void => {
    this.text(node.nodeValue);
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) this.texts(child);
  };

  /**
   * Chrome announces a new element without what is in it, and tells nothing that changes in there until somebody asked for it. The parts of a
   * built-in control are a tree of their own, asked for by their own id. Known rest: what comes and goes before this question arrives.
   */
  private follow(session: CDPSession, node: InsertedNode): void {
    if (!this.taking || node.nodeId === undefined || node.nodeType === 3 || node.nodeType === 8) return;
    const read = session
      .send('DOM.requestChildNodes', { nodeId: node.nodeId, depth: -1, pierce: true })
      .then(
        () => undefined,
        (error: unknown) => {
          // What was in a block that is gone again is read by its own name (InsertedBlocks).
          if (!nodeGone(error)) this.refuse();
        },
      )
      .finally(() => this.reads.delete(read));
    this.reads.add(read);
    for (const part of node.shadowRoots ?? []) this.follow(session, part);
    if (node.contentDocument !== undefined) this.follow(session, node.contentDocument);
  }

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
      const own: Heard = { blocks, told: undefined };
      heard = own;
      this.heard.set(session, own);
      const came = (node: InsertedNode): void => {
        if (node.nodeType !== 3 && node.nodeType !== 8) own.told = undefined;
        this.texts(node);
        blocks.added(node);
        this.follow(session, node);
      };
      session.on('DOM.documentUpdated', () => {
        own.told = undefined;
        blocks.forget();
      });
      session.on('DOM.childNodeInserted', ({ node }) => came(node));
      session.on('DOM.shadowRootPushed', ({ root }) => came(root));
      session.on('DOM.setChildNodes', ({ nodes }) => {
        for (const node of nodes) {
          this.texts(node);
          blocks.added(node);
        }
      });
      session.on('DOM.childNodeCountUpdated', ({ nodeId, childNodeCount }) => {
        own.told = undefined;
        blocks.grew(nodeId, childNodeCount);
        this.follow(session, { nodeId });
      });
      session.on('DOM.childNodeRemoved', ({ nodeId }) => blocks.removed(nodeId));
      session.on('DOM.characterDataModified', ({ characterData }) => this.text(characterData));
      session.on('DOM.attributeModified', ({ name, value }) => {
        if (secretAttribute(name, value)) this.refuse();
      });
      session.on('close', () => this.heard.delete(session));
    }
    const asked = heard;
    const told = asked.told ?? this.ask(session, asked.blocks);
    asked.told = told;
    try {
      await told;
    } catch (error) {
      if (asked.told === told) asked.told = undefined;
      throw error;
    }
  }

  private async ask(session: CDPSession, blocks: InsertedBlocks): Promise<void> {
    await session.send('DOM.enable');
    await session.send('DOM.getDocument', { depth: -1, pierce: true });
    blocks.forget();
  }
}
