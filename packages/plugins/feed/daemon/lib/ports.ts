import type { HeldFeed } from '../../contract/index.ts';

/** One read of the feed's origin: its body, or a sentence for why there is none. Never a throw for an ordinary failure. */
export type FeedBody =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** Where the signed feed is read from. */
export interface FeedSource {
  read(signal: AbortSignal): Promise<FeedBody>;
}

/** The last good feed in the state home. A missing, unreadable or damaged file reads as `undefined`: nothing held. */
export interface FeedDocuments {
  read(): Promise<HeldFeed | undefined>;
  write(held: HeldFeed): Promise<void>;
}
