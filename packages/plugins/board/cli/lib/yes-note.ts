/** `--note` beside a yes: who read the plan or the design, and why it is right. It goes into the task's story, after the yes. */
import { MAX_TASK_NOTE_LENGTH, type TaskActionRequest } from '../../contract/index.ts';
import { refuse } from './errors.ts';

const MOST = MAX_TASK_NOTE_LENGTH - 100;

/** What is to be written, or nothing. One that is too long is refused before the yes is given. */
export const yesNote = (note: string | undefined): string | undefined => {
  const words = note?.trim() ?? '';
  if (words.length > MOST)
    refuse(`--note takes at most ${String(MOST)} letters: this one has ${String(words.length)}, and no yes was given`);
  return words === '' ? undefined : words;
};

/** The request that writes one line into the story of a task. */
export const noteRequest = (text: string): TaskActionRequest => ({ action: 'note', text });

/** Writes it. The yes is given by now, so a story that takes no line is said, and is no failure of the yes. */
export const writeYesNote = async (
  write: (text: string) => Promise<void>,
  what: string,
  words: string | undefined,
): Promise<string | undefined> => {
  if (words === undefined) return undefined;
  try {
    await write(`the yes to ${what}: ${words}`);
    return undefined;
  } catch (error) {
    return `The yes stands, but its note could not be written: ${error instanceof Error ? error.message : String(error)}`;
  }
};
