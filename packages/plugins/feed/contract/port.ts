import { defineEvent, definePort } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { FeedStatus } from './wire.ts';

/**
 * Feed's port: what the verified feed says. Reads only; a read of the origin is the job's and the route's.
 */
export interface FeedApi {
  /** The model ids the feed lists for a provider, in feed order; none when it holds no feed or names no such provider. */
  models(provider: string): Promise<readonly string[]>;
  /**
   * The harness release the feed allows for `key`. A STUB until the slice that applies pins: it answers `undefined`,
   * which every caller reads as "use the compiled pin".
   */
  pin(key: string): Promise<undefined>;
  status(): Promise<FeedStatus>;
}
export const FeedPort = definePort<FeedApi>('feed');

/** A newer verified feed is now in effect. */
export const FeedChanged = defineEvent('feed.changed', z.strictObject({ sequence: z.number().int().positive() }));
