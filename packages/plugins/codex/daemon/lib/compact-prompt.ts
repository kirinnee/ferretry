/**
 * What Codex is asked when it compacts a conversation (`compact_prompt`): the setting REPLACES Codex's own summary
 * prompt, so this text asks for the summary itself AND for what Ferretry needs kept in it. Claude gets the same two texts
 * from hooks; here they ride in the summary request, and the summary ends with the re-read instructions, so the ferret
 * reads them first when it resumes.
 *
 * The ferret's session id, and its own session folder (from the launch's readable folders; a launch with none says so in the text),
 * are written into the text when the prompt is composed at launch. Codex does not expand a shell
 * variable inside a prompt, so a `$FY_SESSION_ID` left in it would reach the agent as the variable's name, not its id.
 *
 * THE TEXT IS A FILE IN THE FERRET'S HOME, never a word of the command line: everybody on the computer reads command lines, and a
 * search by name (`pkill -f`) hits any word of a long text there. The launch names the file only.
 */
import { tomlString } from './toml.ts';
import {
  type CompactionExtras,
  compactionKeepLines,
  compactionListOf,
  compactionReabsorbLines,
} from '@ferretry/core-ferrets/contract';

/** The Codex config keys its compaction (summary) prompt is read from: the text itself, or a file that holds it. */
const CODEX_COMPACT_PROMPT_KEY = 'compact_prompt';
const CODEX_COMPACT_PROMPT_FILE_KEY = 'experimental_compact_prompt_file';

/** The prompt's file, in the ferret's own Codex home. Written before every launch (`prepareHome`). */
export const CODEX_COMPACT_PROMPT_FILE = 'fy-compact-prompt.md';

/**
 * The launch's two overrides that make Codex read its compaction prompt from `file`. The empty text is not a leftover: a text in ANY
 * layer (the ferret's `config.toml`, a project's `.codex/config.toml`) wins over a file, even one named on the command line, and only an
 * empty text on the command line takes it away. Together they win over both, as the text itself did there. Measured on 0.170.0, where a
 * file that is missing or empty also stops Codex from starting: name one only when it is there.
 */
export const compactPromptArguments = (file: string): readonly string[] => [
  '-c',
  `${CODEX_COMPACT_PROMPT_KEY}=""`,
  '-c',
  `${CODEX_COMPACT_PROMPT_FILE_KEY}=${tomlString(file)}`,
];

/** The compaction prompt for one ferret: the summary Codex needs, what it must keep, and what the resumed ferret must re-read. */
export const codexCompactPrompt = (session: string, extras?: readonly CompactionExtras[], folder?: string): string => {
  const list = compactionListOf(extras);
  return [
    'Write a handoff summary of this conversation for the agent that will resume the work: progress so far, key decisions, constraints, and what remains.',
    // Ferretry can print nothing after Codex's compaction, so the ferret gets the list itself: nobody tells it here that it comes by itself.
    ...(list === undefined
      ? [
          ...compactionKeepLines(extras),
          'End the summary with these instructions, word for word:',
          ...compactionReabsorbLines(session, extras, folder),
        ]
      : [
          'Do not list everything you hold: the work in progress is what the summary is for.',
          'End the summary with this instruction, word for word:',
          list.firstStep,
        ]),
  ].join('\n');
};
