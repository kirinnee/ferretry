import type { PullDetail } from '../../../contract/index.ts';
import { ReviewableFiles } from '../compose/index.ts';
import type { PullAddress, PullsClient } from '../../lib/client.ts';
import type { ThingPlace } from '../../lib/thing.ts';

/** The Files tab: the diff with its review threads, and the ways to quote and comment on it (E5, E6, E7). */
export function FilesTab({
  client,
  daemon,
  address,
  pull,
  at,
  refresh,
}: {
  /** The comment or the lines a link led to. */
  readonly at?: ThingPlace | undefined;
  readonly client: PullsClient;
  readonly daemon: string;
  readonly address: PullAddress;
  readonly pull: PullDetail;
  /** How many changes of this PR the page has seen: each one reads the diff and its threads again. */
  readonly refresh: number;
}) {
  return (
    <section aria-label="Files" data-pull-files="">
      <ReviewableFiles address={address} at={at} client={client} daemon={daemon} pull={pull} refresh={refresh} />
    </section>
  );
}
