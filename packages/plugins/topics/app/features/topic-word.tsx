/**
 * HOW THIS TOPIC RUNS, on its own page: "Ask me first" or "Keep going", the owner's press. It is the same word
 * `fy topic autonomy` writes, and it is the lead's right to merge too, so every sentence says so. Nobody asks for it: with none said, the
 * ferrets decide. It stands on an open topic a ferret opened: a word on the project's own topic of an older build (no ferret opened it) would
 * hold for every plan of the project.
 */
import { useState } from 'react';
import type { TopicReadView } from '../../contract/index.ts';
import type { TopicRuntime } from '../lib/topic-runtime.ts';
import { type TopicWord, writeTopicWord } from '../lib/topic-word.ts';
import { ActionButton } from '../shell.ts';

/** While the owner said neither: neither press is in, for neither was said. */
const UNSAID =
  'You said neither yet: its ferrets decide who says yes to a plan, and the lead asks before it merges. Sign-in, money, deleting and going live always come to you.';

const WORDS: readonly { readonly word: TopicWord; readonly label: string; readonly means: string }[] = [
  {
    word: 'ask',
    label: 'Ask me first',
    means:
      'Every plan of this topic comes to you before work starts, and the lead asks before it merges.',
  },
  {
    word: 'own',
    label: 'Keep going',
    means:
      'Its ferrets go on without asking you, and the lead also decides when to merge. Sign-in, money, deleting and going live still come to you.',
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
  const stands = pressed?.over === topic ? pressed.word : topic.topic.autonomy;
  const press = async (word: TopicWord): Promise<void> => {
    await writeTopicWord(runtime.client, id, word);
    setPressed({ word, over: topic });
    onChanged();
  };
  return (
    <fieldset aria-label="How this topic runs" className="fy-topic__word" data-topic-word={stands ?? 'none'}>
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
      <p className="fy-topic__muted">{WORDS.find(each => each.word === stands)?.means ?? UNSAID}</p>
    </fieldset>
  );
}
