/**
 * THE COMMAND TREE OVER A PACK, a section of the pack page that starts closed and reads NOTHING while it is: its body, and with it
 * the read, exists only while the section is open. The same tree as one ferret's (`CommandTreeBody`), added up over the ferrets of
 * the pack. One line over it says what is missing, only if something is.
 */
import { Fold } from '@ferretry/app/ui';
import type { TimePackCalls } from '../../../contract/index.ts';
import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import type { UsageClient } from '../../shell.ts';
import { packEmptyKind, packNothingText, packTreeMissing, packTreeSummary } from './calls-tree-model.ts';
import { CommandTreeBody } from './command-tree.tsx';
import { clockText } from './format.ts';
import { usePackCallsAnalysis } from './use-time.ts';

export function PackCommandTree({
  id,
  client,
  subject,
  shown,
  pollMs,
  ferrets,
}: {
  readonly id: string;
  readonly client: UsageClient;
  readonly subject: string;
  readonly shown: boolean;
  readonly pollMs?: number | undefined;
  /** How many ferrets the pack page shows: the one thing the closed line says without having read the tree. */
  readonly ferrets: number;
}) {
  return (
    <Fold className="mt-2 border-t border-border" id={id} summary={packTreeSummary(ferrets)} title="Command tree">
      <Body client={client} pollMs={pollMs} shown={shown} subject={subject} />
    </Fold>
  );
}

function Body({
  client,
  subject,
  shown,
  pollMs,
}: {
  readonly client: UsageClient;
  readonly subject: string;
  readonly shown: boolean;
  readonly pollMs: number | undefined;
}) {
  const { read, reload } = usePackCallsAnalysis(client, subject, shown, pollMs);
  const { zone } = useInsightsTimeZone();
  const answer: TimePackCalls | undefined =
    read.kind === 'ready' ? read.analysis : read.kind === 'loading' ? read.previous : undefined;
  if (read.kind === 'refused')
    return (
      <div className="tm-refused" role="alert">
        <p>{read.why}</p>
        <button className="tm-btn" onClick={reload} type="button">
          Try again
        </button>
      </div>
    );
  if (answer === undefined)
    return (
      <p className="tm-cap" role="status">
        Reading what ran inside the commands…
      </p>
    );
  const state = { meter: answer.meter, live: answer.live };
  // an empty tree says its reason once: a line over it that says the same is left out
  const missing = packTreeMissing(
    answer.ferrets,
    answer.tree.groups.length === 0 ? packEmptyKind(answer.ferrets, state) : undefined,
  );
  return (
    <div data-pack-tree="">
      {read.kind === 'ready' && read.since !== undefined ? (
        <p className="tm-mut" data-time-stale="">
          Not updated since {clockText(read.since, zone, { seconds: false, day: false })}
        </p>
      ) : null}
      {missing === undefined ? null : (
        <p className="tm-cap" data-pack-tree-missing="">
          {missing}
        </p>
      )}
      <CommandTreeBody nothing={packNothingText(answer.ferrets, state)} state={state} tree={answer.tree} />
    </div>
  );
}
