/**
 * WHEN THE WAY A PERSON CHOSE GETS NO ANSWER, A COMPUTER IS NOT KNOWN TO BE OFFLINE.
 *
 * A device can choose HOW it reaches a computer (Relay, direct, WebRTC, tunnel). Over a narrowed way the device gets no
 * answer, and the computer may just as well be on: nobody can tell which, so no line may call it offline or gone, and no
 * line may claim the way itself is shut. Connections (the one plugin that knows the choice and how well each computer is
 * being reached) tells the shell so, one fact per computer, and every line of the shell that would have said "offline" or
 * "has not answered" says what this device can say truly, and offers the one press that tries another way, first.
 *
 * The shell reads this and decides nothing: with no source (Connections off) or `undefined` for a computer (really off,
 * nothing measured yet, a press already tried and answered nothing, or no other way to try) every line says what it
 * always said.
 */

/** The one press that tries another way ("Back to Relay"). */
export interface WayShutAct {
  readonly label: string;
  readonly run: () => void;
}

/**
 * The chosen way gets no answer for this computer: which way (as the person read it when choosing) and either the press
 * that tries another way, or, once pressed, which way is being tried now (`trying`, no press: the line stays until there
 * is an answer, and never goes back to the old words in between).
 */
export type WayShut =
  | { readonly choice: string; readonly act: WayShutAct; readonly trying?: undefined }
  | { readonly choice: string; readonly trying: string; readonly act?: undefined };

/**
 * Connections' answer, per computer. `of` answers one STABLE value for as long as the fact is the same (it is read as a
 * store snapshot), and `undefined` whenever the fact is not known to hold.
 */
export interface WayShutSource {
  of(daemon: string): WayShut | undefined;
  /** Called when the fact for this computer may have changed. */
  subscribe(daemon: string, listener: () => void): () => void;
  /**
   * A line of the shell now says this for the computer: the plugin's own line for it stands down until `release`, so the
   * person is never offered the same press twice.
   */
  claim(daemon: string): () => void;
}

/**
 * The sentence every line says: what this device can truly say, then the press. While a press is being tried, only that.
 * `tail` is what a page adds about itself once the way is not being tried ("Its ferrets show when it answers.").
 */
export const wayShutWords = (machine: string, way: WayShut, tail = ''): string =>
  way.trying === undefined
    ? `This device can’t reach ${machine} over “${way.choice}”. ${machine} may be on: try another way.${tail}`
    : `Trying ${way.trying}…`;
