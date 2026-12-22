import { type AuditDraft, auditKind } from '@ferretry/core-gate/contract';
import type { CloneAuditRecord } from './clone.ts';

/** A record's text is at most this long (`AuditTextSchema`). */
const TEXT_MAX = 160;

/**
 * As many whole names as fit one record's text, then `+N` for the rest, so a name is never cut in half. Eight characters are kept
 * back for `,+NNN`.
 */
function namesThatFit(list: readonly string[]): string {
  let text = '';
  let named = 0;
  for (const name of list) {
    const next = named === 0 ? name : `${text},${name}`;
    if (next.length > TEXT_MAX - 8) break;
    text = next;
    named += 1;
  }
  if (named === 0) return 'none';
  return named === list.length ? text : `${text},+${String(list.length - named)}`;
}

/**
 * What a copy leaves in the security log, as the records themselves: ONE summary record by import id and ONE per account filed,
 * by the handle it has here (a record's text is short). Names and counts only, never a value.
 *
 * EVERY ROW IS `succeeded`, a copy that stopped part-way included. The summary says `incomplete` and what is held and not
 * confirmed; the accounts it names ARE filed, and a `failed` row would be false for them AND would be folded away: Gate folds
 * failed rows of one kind from one actor within a minute, whatever their subject, so the accounts and the import id would be
 * lost behind another failure. A `succeeded` row of this kind is folded only with an identical one, and each of these names its
 * own subject.
 */
export function cloneAuditDrafts(record: CloneAuditRecord): AuditDraft[] {
  const event = auditKind(record.direction === 'export' ? 'secrets.used' : 'secrets.changed');
  const action = record.direction === 'export' ? 'clone-export' : 'clone-import';
  const note = (subject: string, detail: Record<string, string | number | boolean>): AuditDraft => ({
    event,
    actor: { kind: 'host' },
    subject,
    outcome: 'succeeded',
    detail: { action, importId: record.importId, ...detail },
  });
  const accountsNotConfirmed = record.accountsNotConfirmed ?? [];
  return [
    note(record.importId, {
      peer: record.peer,
      secrets: record.secrets,
      ...(record.accounts === undefined ? {} : { accounts: record.accounts.length }),
      ...(record.seeds === undefined ? {} : { seeds: record.seeds }),
      ...(record.accountsSkipped === undefined ? {} : { accountsSkipped: record.accountsSkipped }),
      // A copy that stopped part-way says so, with the counts and as many secret names as fit (a record's text is short).
      ...(record.incomplete === true
        ? {
            incomplete: true,
            secretsNotConfirmed: (record.secretsNotConfirmed ?? []).length,
            ...(accountsNotConfirmed.length === 0
              ? {}
              : {
                  accountsNotConfirmed: accountsNotConfirmed.length,
                  unconfirmedAccounts: namesThatFit(accountsNotConfirmed),
                }),
            held: namesThatFit(record.secretsHeld ?? []),
            notConfirmed: namesThatFit(record.secretsNotConfirmed ?? []),
          }
        : {}),
    }),
    ...(record.accounts ?? []).map(id => note(id, { account: true })),
  ];
}
