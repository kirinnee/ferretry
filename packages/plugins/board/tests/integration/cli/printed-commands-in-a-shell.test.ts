import { describe, expect, it } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { claimRefusalMessage } from '../../../daemon/lib/board/authority.ts';
import { triageFirstSentence, waitsSentence } from '../../../daemon/lib/work/triage-first.ts';

/** THE COMMANDS A FERRET COPIES OUT OF A SENTENCE, TYPED INTO A REAL SHELL: each reaches the program whole, with its id. */

const task = { id: 'F1', owner: 'maple', assignee: null } as unknown as Pick<Task, 'id' | 'owner' | 'assignee'>;
const SENTENCES: readonly (readonly [string, string])[] = [
  ['his ask is triaged first', triageFirstSentence(task)],
  ['a task that waits', waitsSentence(task, 'it was never started')],
  ['the owner assigns', claimRefusalMessage(task, { kind: 'owner' })],
  [
    'the owner of a helper’s task takes it',
    claimRefusalMessage({ ...task, assignee: 'birch' }, { kind: 'ferret', ferret: 'maple' }),
  ],
];

/** What the reader fills in: the choice in `<a|b>`, a name for `<ferret>`, and nothing for the part in `[ ]` or a `…`. */
const filled = (command: string): string =>
  command
    .replace(/\[[^\]]*\]/gu, '')
    .replace(/<([^|>]+)[^>]*>/gu, '$1')
    .replaceAll('…', '')
    .trim();

/** The words of a command as a shell reads them: what stands in quotes is one. */
const words = (command: string): readonly string[] =>
  (command.match(/"[^"]*"|\S+/gu) ?? []).map(word => word.replaceAll('"', ''));

describe('a printed command in a real shell', () => {
  for (const [name, sentence] of SENTENCES)
    it(`should reach the program with its id: ${name}`, () => {
      const command = /`(fy [^`]+)`/u.exec(sentence)?.[1];
      expect(command).toBeDefined();
      const run = Bun.spawnSync(['bash', '-c', `fy() { printf '%s\\n' "$@"; }\n${filled(command ?? '')}`]);
      expect(run.stderr.toString()).toBe('');
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString().trim().split('\n')).toEqual([...words(filled(command ?? '')).slice(1)]);
      expect(run.stdout.toString()).toContain('F1\n');
    });
});
