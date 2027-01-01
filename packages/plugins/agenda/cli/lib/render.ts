import type { AgendaClearAgentsResult, AgendaOpenPage } from '../../contract/index.ts';
import { ASK_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** "3 open asks on 2 agent ferrets", in the number it is. */
export function describeClear(result: AgendaClearAgentsResult): string {
  return `${plural(result.cleared, 'open ask', 'open asks')} on ${plural(result.ferrets, 'agent ferret', 'agent ferrets')}`;
}

/** One group for each ferret: a ferret with many asks comes from the daemon in several (`lib/rollup.ts`), in the order they are printed in. */
export function oneGroupEach(sessions: AgendaOpenPage['sessions']): AgendaOpenPage['sessions'] {
  const groups = new Map<string, AgendaOpenPage['sessions'][number]>();
  for (const group of sessions) {
    const before = groups.get(group.sessionId);
    groups.set(group.sessionId, before === undefined ? group : { ...before, items: [...before.items, ...group.items] });
  }
  return [...groups.values()];
}

/** The open agenda as a human reads it: each ferret, then its asks, newest facts first as Asks gave them. */
export function renderOpen(page: AgendaOpenPage): string {
  if (page.sessions.length === 0) return 'Nothing is waiting on you.';
  const lines: string[] = [];
  for (const group of page.sessions) {
    lines.push(`${group.sessionId} (${plural(group.items.length, 'ask', 'asks')})`);
    for (const ask of group.items)
      lines.push(`  ${ASK_REFERENCE_SIGIL}${ask.id} [${ask.kind ?? 'task'}] ${ask.subject}`);
  }
  if (page.next !== undefined) lines.push('', `More: pass --after ${page.next}`);
  return lines.join('\n');
}
