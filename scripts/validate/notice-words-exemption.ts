import { resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports`: ONE Conversation test holds the short sentence a person reads in place of a notice against the notice itself, as
 * the Warden and the Agenda write it. The chat knows a notice by its first words, so a copy of those words in the test would stay green on the day
 * their writer words them anew, and the chat would show the ferret's own orders to the person.
 *
 * ONLY THE FILES THAT HOLD THE WORDS, each by its name, for that one test.
 */
export const NOTICE_WORDS_TEST = 'tests/unit/app/composer/ferretry-line.test.ts';

export const NOTICE_WRITERS: Readonly<Record<string, readonly string[]>> = {
  '@ferretry/plugin-agenda': ['rest-nudge', 'turn-nudge'],
  '@ferretry/plugin-warden': [
    'command-judge',
    'command-overrules',
    'done-check',
    'ferret-sentences',
    'fy-rm-hint',
    'idle-alone',
    'jev',
    'lead-report',
    'liveness',
    'remedy',
    'request-coaching',
  ],
};

export function noticeWordsExemption(edge: ImportEdge): boolean {
  if (edge.fromArea !== 'tests' || edge.fromPkg.name !== '@ferretry/plugin-conversation') return false;
  if (edge.from !== resolve(edge.fromPkg.dir, NOTICE_WORDS_TEST)) return false;
  const toPkg = edge.toPkg;
  if (toPkg === undefined || edge.toArea !== 'daemon') return false;
  const target = resolve(edge.from, '..', edge.specifier);
  return (NOTICE_WRITERS[toPkg.name] ?? []).some(file => target === resolve(toPkg.dir, `daemon/lib/${file}.ts`));
}
