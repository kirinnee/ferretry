/**
 * WHAT HAPPENED TO THIS TOPIC, ON ITS OWN PAGE. A topic a ferret closed, deleted or joined into another is archived; its page says which, by whom,
 * why and until when it can be taken back, with the one press that takes it back. A joined topic leads to the END of the chain it was joined into;
 * its own words stay readable under the line. A page that stands open reads the line again by itself when the topic changes.
 */
import { AsksChangedV2, topicReference } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import { openTopic, readTopic, type TopicReadView, type TopicWriteCall } from '../../contract/index.ts';
import { readTidyLineOf } from '../lib/topic-list.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { Button, useLiveRead } from '../shell.ts';
import { TidyWords, untilOf } from './topic-closing.tsx';

// An EMPTY id is "nothing to read" (an open topic draws no line): the hook still runs, the read asks nobody.
const titleOf = async (client: TopicRuntime['client'], id: string): Promise<string | undefined> =>
  id === '' ? undefined : (await readTopic(client, id)).topic.title;
const lineOf = async (client: TopicRuntime['client'], id: string) =>
  id === '' ? undefined : readTidyLineOf(client, id);

export function TopicTidyLine({
  runtime,
  id,
  topic,
  onOpenTopic,
  onChanged,
}: {
  readonly runtime: TopicRuntime;
  readonly id: string;
  readonly topic: TopicReadView;
  readonly onOpenTopic: ((topic: string) => void) | undefined;
  readonly onChanged: () => void;
}) {
  const archived = topic.state === 'archived';
  const { state } = useLiveRead(runtime.client, archived ? id : '', lineOf, AsksChangedV2);
  const line = archived && state.kind === 'ready' ? state.value : undefined;
  const end = topic.joinedInto ?? (line?.kind === 'joined' ? line.into : undefined);
  const target = useLiveRead(runtime.client, archived ? (end ?? '') : '', titleOf, AsksChangedV2).state;
  const [failed, setFailed] = useState<string | undefined>();
  if (!archived || (line === undefined && end === undefined)) return null;
  const undo = (): void => {
    openTopic(runtime.client as unknown as TopicWriteCall, id).then(
      () => {
        setFailed(undefined);
        onChanged();
      },
      cause =>
        setFailed(
          cause instanceof Error && cause.message.trim() !== ''
            ? cause.message.trim()
            : 'It could not be taken back. Try again.',
        ),
    );
  };
  const title = end !== undefined && target.kind === 'ready' ? target.value : undefined;
  return (
    <div className="fy-topic__tidy" data-topic-tidy-line="">
      <p className="fy-topic__muted fy-topic__tidyWords">
        {end === undefined ? (
          <TidyWords line={line} />
        ) : (
          <>
            Joined into{' '}
            {onOpenTopic === undefined ? (
              <span>
                {title === undefined ? '' : `${title} `}
                {topicReference(end)}
              </span>
            ) : (
              <Button
                className="fy-topic__tidyLink"
                onClick={() => onOpenTopic(end)}
                size="sm"
                type="button"
                variant="quiet"
              >
                {title === undefined ? '' : `${title} `}
                {topicReference(end)}
              </Button>
            )}
            {line === undefined ? '.' : <TidyJoin line={line} />}
          </>
        )}
      </p>
      {line === undefined ? null : (
        <Button onClick={undo} size="sm" type="button" variant="quiet">
          {line.kind === 'joined' ? 'Undo' : line.kind === 'deleted' ? 'Bring back' : 'Open again'}
        </Button>
      )}
      {failed === undefined ? null : <p role="alert">{failed}</p>}
    </div>
  );
}

/** The rest of the line of a join: " by Zeus: why. Undo until Jan 29." */
function TidyJoin({ line }: { readonly line: NonNullable<Awaited<ReturnType<typeof readTidyLineOf>>> }) {
  return (
    <>
      {' by '}
      {line.byName}
      {line.why === undefined ? '' : `: ${line.why.replace(/[.\s]+$/u, '')}`}. Undo until {untilOf(line)}.
    </>
  );
}
