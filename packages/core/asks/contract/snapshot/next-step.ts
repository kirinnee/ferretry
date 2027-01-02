import { topicReference } from './ask-reference.ts';

/** What a command says behind a write that leaves a topic open, while the map is on: a topic holds no next step, so its ferret says it there. */
export const nextStepLine = (topic: string): string => {
  const typed = topicReference(topic).slice(1);
  return `Leaving ${typed} open? \`fy map next ${typed} "<next step>"\`: after a compaction that line is what you still know of it.`;
};

/** The same, said by a command: only inside a ferret, and only where the map is known to be on. */
export const nextStepTeller =
  (
    ferret: string | undefined,
    pluginOff: ((plugin: string) => Promise<boolean>) | undefined,
    say: (line: string) => void,
  ) =>
  async (topic: string): Promise<void> => {
    if (ferret === undefined || pluginOff === undefined) return;
    if (!(await pluginOff('map').catch(() => true))) say(nextStepLine(topic));
  };
