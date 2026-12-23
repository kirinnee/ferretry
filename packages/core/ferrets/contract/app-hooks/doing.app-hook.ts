import { isRecord } from './shared/is-record.ts';

/**
 * `ferrets.doing`: what one ferret is doing now, in a few words. The words are the conversation's (its last sentence, or the
 * tools it used, in the words the chat already uses), so Conversation PROVIDES it over its own client on one daemon; Ferrets'
 * first page OFFERS the name and draws what it is given. Without a provider the page says the state and the folder.
 */
export const FERRETS_DOING_HOOK = 'ferrets.doing' as const;

export interface FerretsDoing {
  /**
   * The last step of `ferret` as one line of words, or `undefined` when its conversation says nothing worth a line (or cannot
   * be read). One read of the machine per call; the caller decides how often to ask.
   */
  readonly doing: (ferret: string) => Promise<string | undefined>;
}

/** A provided value is read only when it has the shape: anything else is no provider. */
export const isFerretsDoing = (value: unknown): value is FerretsDoing =>
  isRecord(value) && typeof value.doing === 'function';

export default { name: FERRETS_DOING_HOOK, narrow: isFerretsDoing } as const;
