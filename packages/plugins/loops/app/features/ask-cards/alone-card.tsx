/**
 * THE QUIET LINE (`ask:loops`, key `loops.alone:<task>:g<generation>`): a watch its ferret started for itself began at once, so nobody was asked.
 * The card says what it looks at, how often and until when, and gives ONE button, Stop. It reads the watch LIVE (never the item's words) and
 * stops exactly the start it shows (the digest of the row read), so a card out of date stops nothing. When the watch is past running it says so
 * and has no button; when the yes was taken back (the ferret's mode changed) it says that the owner is asked now.
 */
import { viewerMoment } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useState } from 'react';
import { type LoopsAskCard, WatchEndpoints, type WatchRow } from '../../../contract/index.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import { everyWords, refusalWords } from '../../lib/ask-words.ts';
import './ask-cards.css';
import { VisibleText } from './visible-text.tsx';

type Client = Pick<PluginClient, 'call'>;
type AloneAsk = Extract<LoopsAskCard, { readonly kind: 'alone' }>;

/** What its check does, now and once it is over: only a command runs, everything else is read. */
const DOES = {
  command: ['runs', 'ran'],
  file: ['reads the file', 'read the file'],
  http: ['reads the page', 'read the page'],
  github: ['reads on GitHub', 'read on GitHub'],
} as const;

/** What the card says once the watch is not running on its own any more. */
const PAST = {
  stopped: 'This watch was stopped. Nothing runs.',
  ended: 'This watch has ended. Nothing runs.',
  asked: 'This watch no longer runs on its own: its ferret changed, so you are asked about it now.',
} as const;

const pastOf = (row: WatchRow): keyof typeof PAST | undefined =>
  row.state === 'stopped'
    ? 'stopped'
    : row.state === 'ended'
      ? 'ended'
      : row.approval === 'pending'
        ? 'asked'
        : undefined;

export function AloneCard({
  client,
  card,
  name,
}: {
  readonly client: Client;
  readonly card: AloneAsk;
  /** "the watch “<title of its task>”", or "this watch". */
  readonly name: string;
}): ReactNode {
  const { state, reload } = useLiveRead(
    () => endpointsClient(WatchEndpoints, client).watch({ params: { task: card.task }, quiet: true }),
    [client, card.task],
  );
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="alone" data-watch-state="reading" role="status">
        Reading the watch…
      </p>
    );
  if (state.kind === 'failed')
    return (
      <p className="fy-ask-card__refused" data-ask-card="alone" data-watch-state="unreadable" role="alert">
        {state.why}
      </p>
    );
  const row = state.value;
  const past = pastOf(row);
  const until = row.spec.window === 'forever' ? undefined : row.spec.window.until;
  const stop = async (): Promise<void> => {
    if (sending) return;
    setSending(true);
    setRefusal(null);
    try {
      // The digest of the row that is SHOWN: a watch that changed since is refused, read again, and shown before it can be pressed.
      await client.call('POST /v1/watches/:task/stop', { params: { task: card.task }, body: { digest: row.digest } });
    } catch (failure) {
      setRefusal(refusalWords(failure));
    } finally {
      setSending(false);
      reload();
    }
  };
  return (
    <section
      aria-label="Watch started on its own"
      className="kt-panel fy-ask-card"
      data-ask-card="alone"
      data-watch-state={past ?? 'running'}
    >
      <p className="fy-ask-card__line" data-alone-line="">
        <VisibleText text={`${name[0]?.toUpperCase() ?? ''}${name.slice(1)}`} /> started on its own: it{' '}
        {DOES[row.spec.probe.kind][past === undefined ? 0 : 1]}{' '}
        <code data-watch-target="" style={{ padding: 0 }}>
          <VisibleText text={row.spec.probe.target} />
        </code>{' '}
        {everyWords(row.spec.everySec)}, {until === undefined ? 'until stopped' : `until ${viewerMoment(until)}`}.
      </p>
      {past === undefined ? (
        <div className="fy-ask-card__actions">
          <Button
            busy={sending}
            busyLabel="Stopping…"
            className="fy-ask-card__button"
            data-ask-stop=""
            disabled={sending}
            onClick={() => void stop()}
            type="button"
          >
            Stop
          </Button>
        </div>
      ) : (
        <p className="fy-ask-card__line" data-settled={past} role="status">
          {PAST[past]}
        </p>
      )}
      {refusal === null ? null : (
        <p className="fy-ask-card__refused" data-refused="" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}
