/**
 * TEST-ONLY. What is typed to the stand-in `claude` (`claude-turns.ts`), kept as Claude's own input box keeps it: a text pasted between the
 * terminal's paste marks is ONE text, line breaks and all, and goes only with a key that sends. A program that reads line by line would send
 * the first line of a paste off alone and keep the last one unseen: that is what several messages typed as one turn look like.
 */
export const PASTE_START = '\u001B[200~';
export const PASTE_END = '\u001B[201~';
/** Asks the terminal to put the marks round a paste; tmux adds them only for a program that asked. */
export const ASK_FOR_PASTE_MARKS = '\u001B[?2004h';

/** Enter, and the last key of Claude's send-now chord (Ctrl+X Ctrl+S). */
const SENDS = new Set(['\n', '\r', '\u0013']);
const ERASES = '\u0015';

export class TypedBox {
  /** Typed and not sent. */
  held = '';
  /** What came and can not be read yet: a paste, or a mark, whose end is still on its way. */
  #coming = '';

  /** `shown` hears each text as it comes into the box, `erased` when the box was emptied, by a key or because it was sent. */
  constructor(
    private readonly shown: (text: string) => void,
    private readonly erased: () => void,
    private readonly sent: (message: string) => void,
  ) {}

  /** The box as Claude draws it: every line after the first stands two spaces in. */
  drawn(text = this.held): string {
    return text.replaceAll('\n', '\n  ');
  }

  type(typed: string): void {
    this.#coming += typed;
    while (this.#coming !== '') {
      if (this.#coming.startsWith(PASTE_START)) {
        const end = this.#coming.indexOf(PASTE_END);
        if (end === -1) return;
        this.#add(this.#coming.slice(PASTE_START.length, end).replaceAll('\r', '\n'));
        this.#coming = this.#coming.slice(end + PASTE_END.length);
        continue;
      }
      if (PASTE_START.startsWith(this.#coming)) return;
      const words = /^\P{Cc}+/u.exec(this.#coming)?.[0];
      if (words !== undefined) {
        this.#add(words);
        this.#coming = this.#coming.slice(words.length);
        continue;
      }
      const key = this.#coming.slice(0, 1);
      this.#coming = this.#coming.slice(1);
      if (SENDS.has(key)) this.#send();
      else if (key === ERASES) this.#empty();
    }
  }

  #add(text: string): void {
    this.held += text;
    this.shown(this.drawn(text));
  }

  #empty(): void {
    this.held = '';
    this.erased();
  }

  #send(): void {
    const message = this.held.trim();
    this.#empty();
    if (message !== '') this.sent(message);
  }
}
