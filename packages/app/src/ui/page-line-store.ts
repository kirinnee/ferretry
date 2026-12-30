/**
 * THE LINES THE PAGE SAYS (`page-lines.tsx` draws them): what came of an act a person started from a menu, a drawer or a
 * popover. Such a place shuts while the daemon is still answering, and an answer kept inside it is then seen by nobody. So the
 * answer is not the menu's: whoever sent the act says it here, and it shows wherever the person is by then.
 *
 * ONE LINE PER ACT: a newer answer to the same act on the same ferret takes the older one's place, and the newest line is on
 * top. A REFUSAL stays until it is dismissed (or the act is tried again); an answer leaves by itself. Nothing here tries
 * anything again. Kept for the visit only, never stored.
 */

/** How long an answer that is no refusal stays: long enough for the daemon's longest note to be read without haste. */
export const PAGE_ANSWER_MS = 10_000;

export interface PageLineAbout {
  /** The machine the ferret is on; without it the line has no link. */
  readonly daemon: string | undefined;
  /** The ferret the act was for, by id; absent for an act on the machine's list as a whole. */
  readonly ferret?: string | undefined;
  /** What was asked for (`stop`, `model`): the line of an earlier try gives way to this one. */
  readonly act: string;
}

export interface PageLineWords {
  readonly kind: 'answer' | 'refused';
  /** The sentence. With a ferret it goes straight on after the name: ` was not stopped: …`, `: Pack mode is off.` */
  readonly says: string;
  /** Words before the ferret's name (`The quote is in ` + name + `'s message box.`); the name stays the way to its chat. */
  readonly before?: string | undefined;
  /** The ferret's name, when the caller holds it; else the one last read for this ferret. */
  readonly name?: string | undefined;
  /** What the daemon said beyond its sentence, folded away. */
  readonly detail?: string | undefined;
  /** An answer that also waits to be dismissed. */
  readonly stays?: boolean;
  /** How long this answer stays before it leaves by itself, when that is not {@link PAGE_ANSWER_MS}. */
  readonly leavesAfterMs?: number;
  /**
   * `foot`: over a page that has a place at its foot (`PageStripPlace`), right above its message box, the line stands there and leaves the page's
   * head free: for an act that is done many times in a row from the head. Without such a place it stands under the title as every line.
   */
  readonly at?: 'foot';
  /** One button in the line (an Undo). The line stays: whoever said it says what came of the press, in the same place. */
  readonly press?: { readonly label: string; readonly run: () => void };
  /** Runs when the person dismisses the line, never when it leaves by itself or is replaced. */
  readonly onDismiss?: () => void;
}

export interface PageLine extends PageLineAbout, PageLineWords {
  readonly key: string;
  /** Different for every line said, so a repeated act starts a new line (and a new wait). */
  readonly serial: number;
}

const placeOf = (daemon: string | undefined, ferret: string | undefined): string => JSON.stringify([daemon, ferret]);
const keyOf = ({ daemon, ferret, act }: PageLineAbout): string => JSON.stringify([daemon, ferret, act]);

let lines: readonly PageLine[] = [];
let serial = 0;
const names = new Map<string, string>();
const listeners = new Set<() => void>();

const publish = (next: readonly PageLine[]): void => {
  lines = next;
  for (const listener of [...listeners]) listener();
};

export const pageLines = {
  read: (): readonly PageLine[] => lines,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  /** Says a line, in place of what this act said before. */
  say: (about: PageLineAbout, words: PageLineWords): void => {
    const key = keyOf(about);
    serial += 1;
    const name = words.name ?? names.get(placeOf(about.daemon, about.ferret));
    publish([{ ...about, ...words, name, key, serial }, ...lines.filter(line => line.key !== key)]);
  },
  /** Takes back what this act said: it is being tried again. */
  drop: (about: PageLineAbout): void => {
    const key = keyOf(about);
    if (lines.some(line => line.key === key)) publish(lines.filter(line => line.key !== key));
  },
  /** One line leaves, by its serial, so a line that was replaced meanwhile is not taken for it. */
  leave: (gone: number): void => {
    if (lines.some(line => line.serial === gone)) publish(lines.filter(line => line.serial !== gone));
  },
};

/** Ferrets notes the name of each ferret it reads: a control that knows only the ferret's id still gets a line that names it. */
export const noteFerretName = (daemon: string | undefined, ferret: string, name: string): void => {
  names.set(placeOf(daemon, ferret), name);
};

/** Forgets every line and name (a suite's clean-up). */
export const forgetPageLines = (): void => {
  names.clear();
  publish([]);
};
