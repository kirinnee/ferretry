/**
 * THE QUICK FIX (E11; pure). The work model's round is "reviewers -> dampener -> quick-fix (tools only) -> judge". A quick fix is a
 * fresh ferret that runs ONLY the tools the approved spec names under `## Quick fix` (`- run: <command>`: a formatter, a linter's
 * fixer, an import sorter), commits what they changed and pushes. It is started at most once per round, and only when there is
 * something for it: a checkpoint command failed, or the dampener left notes.
 *
 * A push moves the head, and a moved head voids every verdict (the runner's `moveHead`: a new checkpoint runs the checks again and
 * the reviewers are asked again on the new head), so nothing here decides what the quick fix may be trusted with: the same rounds
 * judge the commit it leaves.
 */
import { specSectionList } from '@ferretry/plugin-board/contract';
import type { Finding } from '../../../contract/index.ts';
import type { Checkpoint } from './checkpoint.ts';

export const QUICK_FIX_SLOT = 'quick-fix';
const RUN = /^run\s*:\s*(\S.*)$/iu;

/** The tools the spec names: its top-level `run:` items under `Quick fix`, trimmed; anything else in the section is not a tool. */
export const quickFixTools = (markdown: string): readonly string[] =>
  (specSectionList(markdown, 'Quick fix')?.items ?? [])
    .filter(item => item.top)
    .flatMap(item => {
      const command = RUN.exec(item.text.trim())?.[1]
        ?.trim()
        .replace(/^`([^`]+)`$/u, '$1');
      return command === undefined ? [] : [command];
    });

/** Whether a quick fix is worth starting: it has tools, and something failed or is a note. (The caller starts it once a round.) */
export const quickFixDue = (input: {
  readonly tools: readonly string[];
  readonly checkpoint: Checkpoint;
  readonly notes: readonly Finding[];
}): boolean =>
  input.tools.length > 0 &&
  (input.notes.length > 0 || input.checkpoint.commands.some(command => command.status === 'fail'));

export const quickFixPrompt = (input: {
  readonly task: string;
  readonly n: number;
  readonly head: string;
  readonly tools: readonly string[];
  readonly failed: readonly string[];
}): string =>
  [
    `You are the quick fixer of round ${String(input.n)} of task ${input.task}: a fresh ferret that did not write this code. The head is ${input.head}. Finish with \`fy signal done "<what you changed>"\`.`,
    `Run ONLY these tools, in your folder, exactly as written (the approved spec names them):\n${input.tools.map(tool => `- ${tool}`).join('\n')}`,
    input.failed.length === 0
      ? ''
      : `These checks failed on the head, so a tool may be what fixes them: ${input.failed.join('; ')}.`,
    'If the tools changed files, commit them (one commit, message "chore: tool fixes") and PUSH. Do NOT edit any file by hand, do not fix logic, do not merge, do not move the task. If the tools changed nothing, push nothing and say so.',
  ]
    .filter(line => line !== '')
    .join('\n\n');
