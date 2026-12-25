/**
 * WHAT FERRETRY TYPED LATELY INTO EACH FERRET'S PANE, kept in memory only: the proof, when a harness that writes no lineage
 * starts a new conversation file (a `/clear` by a Claude without a `derived-from` record), that a file holding one of these
 * texts is that ferret's own (`Harness.followedConversation`'s `typed`). The few most recent per ferret, each for ten minutes.
 * Nothing is written down and a restart forgets it: then the file is simply not proved, as before.
 */
import type { FerretId } from '@ferretry/kernel/contract';

/** How long a typed text may still say whose file a conversation is. */
export const TYPED_TEXT_TTL_MS = 10 * 60 * 1000;

/** How many texts are kept per ferret (a burst of messages, then the `/clear`). */
export const TYPED_TEXTS_KEPT = 4;

export class TypedTexts {
  readonly #byFerret = new Map<FerretId, { readonly text: string; readonly at: number }[]>();

  constructor(private readonly nowMs: () => number) {}

  remember(ferret: FerretId, text: string): void {
    if (text.trim() === '') return;
    const kept = [...(this.#byFerret.get(ferret) ?? []), { text, at: this.nowMs() }];
    this.#byFerret.set(ferret, kept.slice(-TYPED_TEXTS_KEPT));
  }

  /** The texts typed within the time to live, oldest first, each with the time it was typed. */
  recent(ferret: FerretId): readonly { readonly text: string; readonly atMs: number }[] {
    const now = this.nowMs();
    return (this.#byFerret.get(ferret) ?? [])
      .filter(entry => now - entry.at <= TYPED_TEXT_TTL_MS)
      .map(entry => ({ text: entry.text, atMs: entry.at }));
  }

  forget(ferret: FerretId): void {
    this.#byFerret.delete(ferret);
  }
}
