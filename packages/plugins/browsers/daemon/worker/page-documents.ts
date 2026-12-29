import type { BrowserInputEvent } from '../../contract/wire/browser.ts';
import { keyIdentity } from '../stream/input.ts';

/** How long after a new document's first picture an input that names no document is not taken yet. */
export const UNNAMED_GRACE_MS = 300;

/** What becomes of a person's input. A release goes where the pointer was last seen. */
export type InputVerdict = 'send' | 'release' | 'drop';

interface Shown {
  document: number;
  /** No picture of this document has gone out yet. */
  isUnseen: boolean;
  /** Somebody watched the page when this document came. */
  wasWatched: boolean;
  /** From when an input that names no document is taken. */
  openAt: number;
  /** The keys and buttons that went down here and have not come up. */
  readonly held: Set<string>;
}

/**
 * THE NUMBER OF THE DOCUMENT EACH PAGE SHOWS. Every screen is told it before the first picture of the document and names it in every input, which
 * then is for that document alone. No number is given twice, also not after a restart: the count begins at the clock.
 */
export class PageDocuments {
  private readonly pages = new Map<string, Shown>();
  private last = 0;

  constructor(private readonly now: () => number) {}

  number(id: string): number {
    return this.of(id).document;
  }

  /** The page's main frame shows another document. A step inside the same one is none. */
  replaced(id: string, isWatched: boolean): number {
    const { held } = this.of(id);
    const shown = { document: this.next(), isUnseen: true, wasWatched: isWatched, openAt: 0, held };
    this.pages.set(id, shown);
    return shown.document;
  }

  /** Whether no picture of the document that is there now has gone out. */
  isUnseen(id: string): boolean {
    return this.of(id).isUnseen;
  }

  /** A picture of the document that is there now went out. */
  seen(id: string): void {
    const shown = this.of(id);
    if (!shown.isUnseen) return;
    shown.isUnseen = false;
    if (shown.wasWatched) shown.openAt = this.now() + UNNAMED_GRACE_MS;
  }

  /** `named` is the document the input was made over, when the screen says; `isWatched` whether anybody is shown the page at all. */
  verdict(id: string, input: BrowserInputEvent, isWatched: boolean, named?: number): InputVerdict {
    const shown = this.of(id);
    const isMeant = named === undefined ? this.now() >= shown.openAt : named === shown.document;
    if (isMeant && !(shown.isUnseen && isWatched)) return 'send';
    const what = pressOf(input);
    return what?.isDown === false && shown.held.has(what.name) ? 'release' : 'drop';
  }

  /** This input goes to the page. */
  sent(id: string, input: BrowserInputEvent): void {
    const what = pressOf(input);
    if (what === undefined) return;
    if (what.isDown) this.of(id).held.add(what.name);
    else this.of(id).held.delete(what.name);
  }

  forget(id: string): void {
    this.pages.delete(id);
  }

  private of(id: string): Shown {
    let shown = this.pages.get(id);
    if (shown === undefined) {
      shown = { document: this.next(), isUnseen: true, wasWatched: false, openAt: 0, held: new Set() };
      this.pages.set(id, shown);
    }
    return shown;
  }

  private next(): number {
    this.last = Math.max(this.now(), this.last + 1);
    return this.last;
  }
}

/** The key or button an input presses or lets go. */
function pressOf(input: BrowserInputEvent): { readonly name: string; readonly isDown: boolean } | undefined {
  if (input.kind === 'key') return { name: `key ${keyIdentity(input)}`, isDown: input.type === 'keyDown' };
  if (input.kind !== 'mouse' || (input.type !== 'mousePressed' && input.type !== 'mouseReleased')) return undefined;
  return { name: `button ${input.button ?? 'none'}`, isDown: input.type === 'mousePressed' };
}
