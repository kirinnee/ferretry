/**
 * WHAT A BROWSER PROGRAM SAYS, ON ITS WAY OVER A LINK THAT MAY BE SLOW. The program writes a picture whenever Chrome draws one and looks at no
 * line, so it is always read here: held back, the pictures would only grow in its memory. Two rules keep it small and quick:
 *
 * - OF EACH PAGE ONLY THE NEWEST PICTURE WAITS. One that a newer one has overtaken is dropped. Everything else goes in its order, before the
 *   pictures that wait, and nothing of it is dropped.
 * - LITTLE IS ON ITS WAY. The daemon says what it took, and no more than arrives within {@link SOON_MS} goes ahead of it: what a person types in a
 *   terminal on the same link comes after all that was sent before it.
 */

/** A piece that took longer than this to be taken says that too much was on its way. Over a line whose own way is longer, pictures come slower. */
const SOON_MS = 500;
export const WINDOW_MIN_CHARS = 16 * 1024;
const WINDOW_MAX_CHARS = 1024 * 1024;
const PIECE_MAX_CHARS = 8 * 1024;
/** What may wait that is no picture. The largest line the program may say is well below it. */
export const REST_MAX_CHARS = 48 * 1024 * 1024;

/** The program writes its records itself, `type` first, and a page's name is its own word. What looks otherwise is no picture and keeps its place. */
const ABOUT_A_PICTURE = /^\{"type":"screencast-([a-z]{1,20})","pageId":"([^"\\]{1,200})"/u;

export class Outgoing {
  /** A line that has not ended yet, as it came. */
  readonly #begun: string[] = [];
  #begunChars = 0;
  readonly #rest: string[] = [];
  #restChars = 0;
  readonly #pictures = new Map<string, string>();
  #going = '';
  readonly #onTheWay: { readonly chars: number; readonly at: number }[] = [];
  #ahead = 0;
  #window = WINDOW_MIN_CHARS;
  #over = false;
  #empty: (() => void) | undefined;

  constructor(
    private readonly send: (piece: string) => void,
    private readonly now: () => number,
    /** More waits than may: this page is to be closed, and nothing else. */
    private readonly tooMuch: () => void,
    private readonly mostAhead = WINDOW_MAX_CHARS,
    private readonly pieceChars = PIECE_MAX_CHARS,
  ) {}

  /** What the program said, cut anywhere. */
  say(text: string): void {
    if (this.#over) return;
    let from = 0;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', from)) {
      this.#begun.push(text.slice(from, end + 1));
      from = end + 1;
      const line = this.#begun.join('');
      this.#begun.length = 0;
      this.#begunChars = 0;
      this.#line(line);
    }
    if (from < text.length) {
      this.#begun.push(text.slice(from));
      this.#begunChars += text.length - from;
    }
    if (this.#going.length + this.#restChars + this.#begunChars > REST_MAX_CHARS) {
      this.stop();
      this.tooMuch();
    } else this.#go();
  }

  /** The daemon has this many characters more. */
  took(chars: number): void {
    for (let left = chars; left > 0; ) {
      const first = this.#onTheWay.shift();
      if (first === undefined) break;
      left -= first.chars;
      this.#ahead -= first.chars;
      this.#window =
        this.now() - first.at > SOON_MS
          ? Math.max(WINDOW_MIN_CHARS, this.#window / 2)
          : Math.min(this.mostAhead, this.#window + first.chars);
    }
    this.#go();
  }

  /** The program has ended: what it said last goes still, its pictures do not. */
  async ended(): Promise<void> {
    if (this.#over) return;
    this.#pictures.clear();
    this.#keep(this.#begun.splice(0).join(''));
    this.#begunChars = 0;
    await new Promise<void>(done => {
      this.#empty = done;
      this.#go();
    });
  }

  /** Nothing more goes. */
  stop(): void {
    this.#over = true;
    this.#begun.length = 0;
    this.#rest.length = 0;
    this.#pictures.clear();
    this.#going = '';
    this.#empty?.();
  }

  #line(line: string): void {
    const [, kind, page = ''] = ABOUT_A_PICTURE.exec(line) ?? [];
    if (kind === 'frame') {
      // Behind the pictures of other pages, so each page has its turn.
      this.#pictures.delete(page);
      this.#pictures.set(page, line);
      return;
    }
    if (kind !== undefined) {
      const older = this.#pictures.get(page);
      this.#pictures.delete(page);
      // The page shows another document now: a picture of the one before must not come after that word. Any other word comes after its picture.
      if (older !== undefined && kind !== 'document') this.#keep(older);
    }
    this.#keep(line);
  }

  #keep(line: string): void {
    if (line === '') return;
    this.#rest.push(line);
    this.#restChars += line.length;
  }

  #next(): string | undefined {
    if (this.#rest.length > 0) {
      this.#restChars = 0;
      return this.#rest.splice(0).join('');
    }
    const [first] = this.#pictures;
    if (first !== undefined) this.#pictures.delete(first[0]);
    return first?.[1];
  }

  #go(): void {
    while (!this.#over) {
      if (this.#going === '') this.#going = this.#next() ?? '';
      if (this.#going === '') {
        this.#empty?.();
        return;
      }
      if (this.#ahead >= this.#window) return;
      // Never in the middle of a character of two halves: each piece becomes bytes by itself there.
      const half = /[\uD800-\uDBFF]$/u.test(this.#going.slice(0, this.pieceChars)) ? 1 : 0;
      const piece = this.#going.slice(0, this.pieceChars + half);
      this.#going = this.#going.slice(piece.length);
      this.#ahead += piece.length;
      this.#onTheWay.push({ chars: piece.length, at: this.now() });
      this.send(piece);
    }
  }
}
