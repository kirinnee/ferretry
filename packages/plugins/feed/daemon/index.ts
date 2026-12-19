import { implementDaemon } from '@ferretry/kernel/manifest';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { FEED_KEYS, FEED_ORIGIN, FEED_READ_EVERY, FeedChanged } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { StateFeedDocuments } from './adapters/documents.ts';
import { HttpFeedSource } from './adapters/http-source.ts';
import { feedRoutes } from './lib/routes.ts';
import { FeedService } from './lib/service.ts';
import type { FeedCrypto } from './lib/verify.ts';

/**
 * What a test may stand in. The product passes none: it reads the compiled origin and trusts only the compiled keys, so
 * a test key is never part of a build. An injected `origin` also becomes an allowed host, beside the compiled one.
 */
export interface FeedDaemonOptions {
  readonly keys?: readonly string[];
  readonly origin?: string;
  readonly crypto?: FeedCrypto;
}

/** The job's id: the hourly read, run at boot, and the one a Refresh joins. */
export const FEED_READ_JOB = 'feed.read';

/**
 * Feed (daemon half): a kernel job reads the signed feed every hour (and once at boot); a bad read keeps the last good
 * feed and says why. `GET /v1/feed` answers what is held; `POST /v1/feed/refresh` joins or starts the read and answers
 * what it found, so Refresh is one read shared with the hourly job, never a second one beside it.
 */
export function feedDaemon(options: FeedDaemonOptions = {}) {
  const origin = options.origin ?? FEED_ORIGIN;
  return implementDaemon(manifest, {
    build: ({ kernel }) => {
      const service = new FeedService({
        source: new HttpFeedSource(kernel.fetch, origin),
        documents: new StateFeedDocuments(kernel.state),
        crypto: options.crypto ?? new WebCryptoCloneCrypto(),
        keys: options.keys ?? [FEED_KEYS.current, FEED_KEYS.next],
        nowMs: () => kernel.clock.nowMs(),
        log: kernel.log,
        onChanged: sequence => kernel.events.publish(FeedChanged, { sequence }),
      });
      kernel.jobs.add({
        id: FEED_READ_JOB,
        schedule: { every: FEED_READ_EVERY },
        run: async signal => {
          await service.refresh(signal);
        },
      });
      return {
        routes: feedRoutes(service),
        provides: {
          feed: {
            models: async provider => await service.models(provider),
            pin: async () => undefined,
            status: async () => await service.status(),
          },
        },
        resolvers: {
          'feed-origin': () => (options.origin === undefined ? [] : [new URL(options.origin).host]),
        },
      };
    },
  });
}

export default feedDaemon();
