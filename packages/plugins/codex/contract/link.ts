/**
 * The link to a ferret's own `codex app-server`: the port the Codex plugin's protocol parts (drafts, send, stop) and
 * the Ferret-tail's Translator talk through. A TYPE-ONLY file: the adapter that implements it owns the proxy child,
 * the clock and the reconnects (`daemon/adapters/app-server-link.ts`); nothing here does I/O.
 *
 * Two promises the port makes to its callers:
 * - It speaks for ONE thread, the one the launch named. It never picks "the first loaded thread" (the TUI opens side
 *   threads beside the ferret's own).
 * - It never answers a server request. The TUI shares the server and the first answer wins, so even a refusal of a
 *   request this client does not read would pre-empt the TUI's approval. Answering is a later, deliberate change (FT-16).
 */
/** Where the link is in its life. `down` means a reconnect is scheduled; `stopped` is final. */
export type CodexLinkState = 'connecting' | 'ready' | 'down' | 'stopped';

/** Why a request did not get an answer. `refused` is the server's own refusal; the rest are the link's. */
export type CodexRequestFailure =
  /** The link was not `ready` when asked, or the connection dropped while the request was waiting. */
  | { readonly ok: false; readonly reason: 'link-down'; readonly method: string }
  /** No reply within the request's own deadline. Only this request fails; the link stays up. */
  | { readonly ok: false; readonly reason: 'timeout'; readonly method: string }
  | { readonly ok: false; readonly reason: 'stopped'; readonly method: string }
  /** The server answered with an error. `message` is the server's sentence: show it, never log it. */
  | {
      readonly ok: false;
      readonly reason: 'refused';
      readonly method: string;
      readonly code?: number;
      readonly message: string;
    };

export type CodexRequestResult = { readonly ok: true; readonly result: unknown } | CodexRequestFailure;

export interface CodexRequestOptions {
  /** How long this request may wait for its reply. */
  readonly timeoutMs?: number;
}

export interface CodexLink<Event> {
  /** Where the link is now. */
  readonly state: CodexLinkState;
  /**
   * Ask the server something. Total: it never rejects, it answers a {@link CodexRequestResult}. A request made while the
   * link is not `ready` fails at once with `link-down` rather than waiting for a connection that may not come.
   */
  request(method: string, params: unknown, options?: CodexRequestOptions): Promise<CodexRequestResult>;
  /**
   * Everything the server says about the thread from now on, as parsed events. After a reconnect the stream says
   * `reconnected` (deltas in between are gone) and then re-states the thread with a `thread-snapshot`. A reader that falls
   * too far behind is told the same way and loses what it had not read. Each call is its own subscription; ending the
   * loop (or `stop`) ends it.
   */
  events(): AsyncIterable<Event>;
  /**
   * Close OUR end: the WebSocket, then the `proxy` child. Never the server, and never a request to it: the ferret's
   * app-server and its TUI keep running.
   */
  stop(): Promise<void>;
}
