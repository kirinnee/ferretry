import type { Log } from '@ferretry/kernel/contract';
import type { FerretId } from '../../../contract/index.ts';
import type { FirstTaskRecovery } from './service.ts';

/**
 * The one line a restart says about a ferret's possibly lost first task: fixed words naming the reason, the ferret's id and
 * nothing of its task or prompt. A settled first task is the ordinary case and says nothing, and so does a ferret that is not a
 * working one with a pane.
 */
const WORDS: Readonly<Partial<Record<FirstTaskRecovery, readonly ['info' | 'warn', string]>>> = {
  typed: ['info', 'a restart typed the first task a crash had left untyped'],
  failed: ['warn', 'a restart could not type the first task a crash had left untyped; the ferret is left as it is'],
  begun: ['warn', 'a restart found the first task begun but never settled, so it was not typed again'],
  'too-old': ['info', 'a restart left the first task alone: the ferret started longer ago than a crash window'],
  'not-first': [
    'info',
    'a restart left the first task alone: this launch is not the ferret\u2019s first of a new conversation',
  ],
  unreadable: [
    'warn',
    'a restart left the first task alone: it, or who wrote it, could not be read or is not the start\u2019s own',
  ],
};

export function logFirstTaskRecovery(
  log: Pick<Log, 'info' | 'warn'>,
  ferret: FerretId,
  recovered: FirstTaskRecovery,
): void {
  const said = WORDS[recovered];
  if (said !== undefined) log[said[0]](said[1], { ferret, recovered });
}
