import { type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import type { CloneAuditRecord } from './clone.ts';

/**
 * What a copy leaves in the security log, as the records themselves: one summary record by import id and one per account by
 * handle (a record's text is short). Names and counts only, never a value.
 */
export function cloneAuditDrafts(record: CloneAuditRecord): AuditDraft[] {
  const event = auditKind(record.direction === 'export' ? 'secrets.used' : 'secrets.changed');
  const action = record.direction === 'export' ? 'clone-export' : 'clone-import';
  const names = (list: readonly string[]): string => list.join(',').slice(0, 160) || 'none';
  const note = (subject: string, detail: Record<string, string | number | boolean>): AuditDraft => ({
    event,
    actor: { kind: 'host' },
    subject,
    outcome: record.incomplete === true ? 'failed' : 'succeeded',
    detail: { action, importId: record.importId, ...detail },
  });
  return [
    note(record.importId, {
      peer: record.peer,
      secrets: record.secrets,
      ...(record.accounts === undefined ? {} : { accounts: record.accounts.length, seeds: record.seeds === true }),
      ...(record.accountsSkipped === undefined ? {} : { accountsSkipped: record.accountsSkipped }),
      // A copy that stopped part-way says so, with the handles that are here and the secrets that are not (a record's text is short).
      ...(record.incomplete === true
        ? {
            incomplete: true,
            accountsFiled: names(record.accounts ?? []),
            secretsNotFiled: names(record.secretsNotFiled ?? []),
          }
        : {}),
    }),
    ...(record.accounts ?? []).map(id => note(id, { account: true })),
  ];
}
