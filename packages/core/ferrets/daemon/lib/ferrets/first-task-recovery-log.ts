import type { Log } from '@ferretry/kernel/contract';
import type { FerretId } from '../../../contract/index.ts';
import type { FirstTaskRecovery, OwedFirstTask } from './service.ts';

/**
 * The one line a restart says about a ferret's possibly lost first task: fixed words naming the reason, the ferret's id and
 * nothing of its task or prompt. EVERY outcome is listed (a new one cannot be added without saying what it prints): `null` is
 * the ordinary case that says nothing — a settled first task, a ferret with no first task of its own to recover (a later turn, a
 * person's turn one). Every skip says why.
 */
const WORDS: Readonly<Record<FirstTaskRecovery, readonly ['info' | 'warn', string] | null>> = {
  typed: ['info', 'a restart typed the first task a crash had left untyped'],
  failed: [
    'warn',
    'a restart could not finish typing the first task a crash had left untyped (the pane, or a message that arrived first, stopped it); the ferret is left as it is',
  ],
  begun: ['warn', 'a restart found the first task begun but never settled, so it was not typed again'],
  'too-old': ['info', 'a restart left the first task alone: the ferret started longer ago than a crash window'],
  'not-first': [
    'info',
    'a restart left the first task alone: this launch is not the ferret\u2019s first of a new conversation',
  ],
  unreadable: ['warn', 'a restart left the first task alone: reading it or who wrote it failed'],
  stopping: [
    'info',
    'a restart left the first task alone: a stop was seen before the write boundary, nothing was typed',
  ],
  'not-running': [
    'info',
    'a restart left the first task alone: the ferret is not running (gone, or neither working nor idle)',
  ],
  'no-pane': ['info', 'a restart left the first task alone: the ferret has no pane to type into'],
  unavailable: ['warn', 'a restart left the first task alone: this daemon has no way to read a first task back'],
  settled: null,
  'no-task': null,
};

export function logFirstTaskRecovery(
  log: Pick<Log, 'info' | 'warn'>,
  ferret: FerretId,
  recovered: FirstTaskRecovery,
): void {
  const said = WORDS[recovered];
  if (said !== null) log[said[0]](said[1], { ferret, recovered });
}

/**
 * The one line a RESUME says about the first task a refused start left owed (a repository's files waited for an approval):
 * a closed word and the ferret's id, never the task, a path or a prompt. `typed` is the ordinary good case; the others say the
 * task was NOT typed by this resume, and why.
 */
const OWED_WORDS: Readonly<Record<OwedFirstTask, readonly ['info' | 'warn', string]>> = {
  typed: ['info', 'a resume typed the first task a refused start had left untyped'],
  failed: [
    'warn',
    'a resume could not finish typing the first task; the next start types it only if it was never begun',
  ],
  begun: ['warn', 'a resume found the first task begun but never settled, so it was not typed again'],
  doubt: ['warn', 'a resume left the first task alone: whether it was ever typed could not be read'],
  'ran-before': [
    'info',
    'a resume did not type the first task: this ferret had launched before, or names a conversation',
  ],
  'stopped-by-hand': [
    'info',
    'a resume did not type the first task: a person stopped this ferret before it ever ran, or resumed it in the app; its page shows the words as not sent',
  ],
};

export function logOwedFirstTask(log: Pick<Log, 'info' | 'warn'>, ferret: FerretId, outcome: OwedFirstTask): void {
  const [level, words] = OWED_WORDS[outcome];
  log[level](words, { ferret, outcome });
}
