/**
 * HOW THIS TOPIC RUNS, on its own page: "Ask me first" or "Keep going", the owner's press. It is the same word the Board asks for once per topic
 * and `fy topic autonomy` writes, and it is the lead's right to merge too, so both sentences say so. It stands on an open topic a ferret opened: on the project's own topic for approvals (no ferret opened it) every
 * plan comes to the owner whatever is stored, so a press there would promise what does not happen.
 */
import { topicAutonomy } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import type { TopicReadView } from '../../contract/index.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { type TopicWord, writeTopicWord } from '../lib/topic-word.ts';
import { ActionButton } from '../shell.ts';

const WORDS: readonly { readonly word: TopicWord; readonly label: string; readonly means: string }[] = [
  {
    word: 'ask',
    label: 'Ask me first',
    means:
      'Every plan to build something comes to you first, and the lead is told to ask before it merges. With Keep going they do both without asking.',
  },
  {
    word: 'own',
    label: 'Keep going',
    means:
      'Its ferrets build what they planned themselves without asking, and the lead decides when to merge. Risky steps still come to you.',
  },
];

export function TopicWordPress({
  runtime,
  id,
  topic,
  onChanged,
}: {
  readonly runtime: TopicRuntime;
  readonly id: string;
  readonly topic: TopicReadView;
  readonly onChanged: () => void;
}) {
  // What was pressed here, until the page has read the topic anew: the old word never stands there again for a moment after the press.
  const [pressed, setPressed] = useState<{ readonly word: TopicWord; readonly over: TopicReadView }>();
  if (topic.state !== 'open' || topic.lead === undefined || topic.joinedInto !== undefined) return null;
  const stands = pressed?.over === topic ? pressed.word : topicAutonomy(topic.topic);
  const press = async (word: TopicWord): Promise<void> => {
    await writeTopicWord(runtime.client, id, word);
    setPressed({ word, over: topic });
    onChanged();
  };
  return (
    <fieldset aria-label="How this topic runs" className="fy-topic__word" data-topic-word={stands}>
      {WORDS.map(({ word, label }) => (
        <ActionButton
          aria-pressed={stands === word}
          key={word}
          onAction={() => press(word)}
          size="sm"
          variant={stands === word ? 'secondary' : 'quiet'}
        >
          {label}
        </ActionButton>
      ))}
      <p className="fy-topic__muted">{WORDS.find(each => each.word === stands)?.means}</p>
    </fieldset>
  );
}
