/**
 * WORDS HANDED TO THE NEW FERRET PAGE, inside the app only. A plugin's page that wants a new ferret to be asked something
 * gives the words here and then opens New ferret, which shows them in the ordinary, editable "what to do" box; nothing
 * starts until the person presses Start ferret. Never through the address: an outside link must not be able to put words into a
 * ferret's instructions. Held in memory for one machine, read once, and gone on a reload.
 */
export interface NewFerretHandoff {
  give(daemon: string, prompt: string): void;
  /** What waits for this machine's New ferret page, without taking it (a render may run twice). */
  peek(daemon: string): string | undefined;
  /** The page is up and has it: nothing waits any more. */
  clear(): void;
}

export function createNewFerretHandoff(): NewFerretHandoff {
  let held: { readonly daemon: string; readonly prompt: string } | undefined;
  return {
    give(daemon, prompt) {
      held = { daemon, prompt };
    },
    peek: daemon => (held?.daemon === daemon ? held.prompt : undefined),
    clear() {
      held = undefined;
    },
  };
}

/** The app's one hand-off: the giver and the New ferret page meet here. */
export const newFerretHandoff: NewFerretHandoff = createNewFerretHandoff();
