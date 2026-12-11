import type { StatePort } from '@ferretry/kernel/contract';
import { FEED_HELD, type HeldFeed } from '../../contract/index.ts';
import type { FeedDocuments } from '../lib/ports.ts';

/**
 * The last good feed inside this plugin's state folder. It is only a kept copy of a public signed file, so a damaged one
 * reads as nothing held (the state file declares it `narrower`) and the next signed read replaces it.
 */
export class StateFeedDocuments implements FeedDocuments {
  constructor(private readonly state: StatePort) {}

  async read(): Promise<HeldFeed | undefined> {
    const read = await this.state.read(FEED_HELD);
    return read.ok ? read.value : undefined;
  }

  async write(held: HeldFeed): Promise<void> {
    await this.state.write(FEED_HELD, held);
  }
}
