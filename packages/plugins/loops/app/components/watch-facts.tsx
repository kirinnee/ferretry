/** WHAT A WATCH IS DOING, and Stop while it looks: the same lines in the Watches tab of a topic and on the page of its task. */
import { viewerMoment } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { MAX_WATCH_MESSAGES, type WatchRow } from '../../contract/watch-wire.ts';
import { VisibleText } from '../features/ask-cards/visible-text.tsx';
import { useMayStop, useStopWatch } from '../hooks/use-stop-watch.ts';
import { everyWords, messageWords } from '../lib/ask-words.ts';
import { quietLine } from '../lib/topic-watches.ts';
import './watch-facts.css';

const STATE_WORDS = { active: 'Active', stopped: 'Stopped', ended: 'Ended' } as const;
const WINDOW_WORDS = {
  running: 'The window is open.',
  'passed-quiet': 'The window passed quietly.',
  'passed-with-wakes': 'The window passed, with wakes.',
  stopped: 'Stopped.',
} as const;

export function WatchFacts({
  client,
  watch,
  again,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly watch: WatchRow;
  readonly again: () => void;
}) {
  const { sending, refusal, stop } = useStopWatch(client, again);
  const mayStop = useMayStop();
  const last = watch.recent[0];
  const { probe, everySec, window } = watch.spec;
  const waits = watch.state === 'active' && watch.approval === 'pending';
  return (
    <>
      <p className="fy-watch__line">
        {waits
          ? 'Not watching yet: it waits for your yes.'
          : `${STATE_WORDS[watch.state]}. ${WINDOW_WORDS[watch.window.state]}`}
      </p>
      <p className="fy-watch__line" data-watch-what="">
        {probe.kind === 'command' ? 'Runs' : 'Reads'}{' '}
        <code className="fy-watch__target">
          <VisibleText text={probe.target} />
        </code>{' '}
        {everyWords(everySec)}, {window === 'forever' ? 'until stopped' : `until ${viewerMoment(window.until)}`}.
      </p>
      <p className="fy-watch__line" data-quiet="">
        {quietLine(watch, viewerMoment)}
      </p>
      <p className="fy-watch__line" data-last="">
        {last === undefined
          ? 'No check on record.'
          : `Last check ${viewerMoment(last.at)}: ${last.outcome === 'wake' ? 'found something' : 'quiet'}.`}
      </p>
      {watch.state === 'active' && (watch.messagesToday ?? 0) >= MAX_WATCH_MESSAGES ? (
        <p className="fy-watch__line" data-messages-full="">
          {messageWords(watch)}
        </p>
      ) : null}
      {/* One that waits for the yes is answered on its item, where Not needed ends it. */}
      {watch.state === 'active' && !waits && mayStop ? (
        <Button
          busy={sending}
          busyLabel="Stopping…"
          className="fy-watch__stop"
          data-watch-stop={watch.task}
          disabled={sending}
          onClick={() => void stop(watch)}
          size="sm"
          type="button"
          variant="secondary"
        >
          Stop
        </Button>
      ) : null}
      {refusal === null ? null : (
        <p className="fy-watch__refused" data-refused="" role="alert">
          {refusal}
        </p>
      )}
    </>
  );
}
