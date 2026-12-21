import { createHash, randomUUID } from 'node:crypto';
import type { McpSignInAsksFile, McpSignInEpisode } from '../../../contract/index.ts';

/** What a request says: words for the owner, never a token or an address. */
interface SignInAskText {
  readonly title: string;
  readonly why: string;
  readonly howToResolve: string;
}

export interface SignInAskPorts {
  readonly now: () => number;
  /** The open episodes. Throws when the file is damaged: nothing is raised then (an unknown ledger could raise twice). */
  readonly read: () => Promise<McpSignInAsksFile>;
  readonly write: (file: McpSignInAsksFile) => Promise<void>;
  /**
   * Raises the one request under this key (a repeat of the same key is the same request) and answers its id, or `undefined` when the
   * Asks port is not there. Never throws.
   */
  readonly raise: (
    request: SignInAskText & { readonly key: string; readonly server: string },
  ) => Promise<string | undefined>;
  /** True only when Asks acknowledged withdrawal. */
  readonly close: (id: string, note: string) => Promise<boolean>;
  /** undefined = Asks unavailable, null = confirmed absent, string = accepted raise (open or closed). */
  readonly recover: (key: string) => Promise<string | null | undefined>;
  /** The server as a person names it. */
  readonly nameOf: (server: string) => string;
}

export type SignInReason = McpSignInEpisode['reason'];

const keyOf = (episode: McpSignInEpisode): string =>
  `mcp.sign-in:${createHash('sha256')
    .update(`${episode.server}#${episode.id ?? String(episode.since)}`)
    .digest('hex')
    .slice(0, 24)}`;

/** The most episodes kept: a machine with more servers than this needing a sign-in at once has bigger trouble. */
const MAX_EPISODES = 1_024;

function textOf(name: string, reason: SignInReason): SignInAskText {
  const shown = name.replace(/\s+/gu, ' ').slice(0, 120);
  return {
    title: `Sign in again: ${shown}`.slice(0, 240),
    why:
      reason === 'refused'
        ? `${shown} refused to renew its sign-in, so your ferrets cannot use it until you sign in again. Other tools keep working.`
        : `A ferret started without ${shown} because no sign-in is held for it. Other tools work; this one waits for you.`,
    howToResolve: `Open Settings › Sign-ins and use Sign in beside ${shown}. This request closes by itself when the sign-in finishes. Not now is fine: it will not be raised again until you have signed in once.`,
  };
}

/**
 * THE "SIGN IN AGAIN" REQUEST (cases 10 and 11 of limits.mdx): ONE request per server per episode.
 *
 * - {@link needed}: a launch left the server out because no token is held, or the provider truly refused to renew. The first call of an
 *   episode raises the request; every later one (another launch, a second refusal, a daemon restart) raises nothing, whatever the owner
 *   did with the request. A request that could not be raised (the Asks port was not there) is tried again at the next call.
 * - {@link signedIn}: a sign-in FINISHED. The request is withdrawn and the episode ends, so a later refusal is a new episode and a new request.
 * - A transient failure (no network, a 5xx) is never a reason: the caller does not call {@link needed} for it.
 *
 * The ledger is written BEFORE the raise (so a crash between the two retries the same key, and the Asks store dedupes it) and calls run one
 * at a time (three launches at once raise one request).
 */
export class SignInAsks {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: SignInAskPorts) {}

  needed(server: string, reason: SignInReason): Promise<'raised' | 'open' | 'unknown'> {
    return this.serial(async () => {
      let file: McpSignInAsksFile;
      try {
        file = await this.ports.read();
      } catch {
        return 'unknown';
      }
      const open = file.episodes.find(episode => episode.server === server && !episode.closing);
      if (open?.askId !== undefined) return 'open';
      let episode: McpSignInEpisode = open ?? { server, reason, since: this.ports.now(), id: randomUUID() };
      if (open === undefined) {
        if (file.episodes.length >= MAX_EPISODES) return 'unknown';
        file = { format: 1, episodes: [...file.episodes, episode] };
        await this.ports.write(file);
      }
      const askId = await this.ports.raise({
        ...textOf(this.ports.nameOf(server), episode.reason),
        key: keyOf(episode),
        server,
      });
      if (askId === undefined) return 'unknown';
      episode = { ...episode, askId };
      await this.ports.write({
        format: 1,
        episodes: file.episodes.map(entry => (keyOf(entry) === keyOf(episode) ? episode : entry)),
      });
      return 'raised';
    });
  }

  signedIn(server: string): Promise<void> {
    return this.serial(async () => {
      let file = await this.ports.read();
      if (!file.episodes.some(episode => episode.server === server)) return;
      file = {
        format: 1,
        episodes: file.episodes.map(episode => (episode.server === server ? { ...episode, closing: true } : episode)),
      };
      await this.ports.write(file);
      await this.withdraw(file);
    });
  }

  /** Boot and the periodic job retry withdrawals, including raises whose acknowledgement was lost. */
  retry(): Promise<void> {
    return this.serial(async () => await this.withdraw(await this.ports.read()));
  }

  private async withdraw(initial: McpSignInAsksFile): Promise<void> {
    let file = initial;
    for (const episode of initial.episodes.filter(entry => entry.closing)) {
      const id = episode.askId ?? (await this.ports.recover(keyOf(episode)));
      if (
        id === undefined ||
        (id !== null &&
          !(await this.ports.close(id, `Signed in to ${this.ports.nameOf(episode.server)}; nothing more to do.`)))
      )
        continue;
      file = { format: 1, episodes: file.episodes.filter(entry => entry !== episode) };
      await this.ports.write(file);
    }
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
