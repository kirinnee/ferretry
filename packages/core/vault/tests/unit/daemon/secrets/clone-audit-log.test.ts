import { describe, it } from 'bun:test';
import { type AuditRecord, auditKind } from '@ferretry/core-gate/contract';
import should from 'should';
import {
  AuditLog,
  type AuditJournalPort,
  type AuditRotation,
  type AuditStore,
} from '../../../../../gate/daemon/lib/audit/service.ts';
import type { DaemonId, SecretImportId } from '../../../../contract/index.ts';
import type { CloneAuditRecord } from '../../../../daemon/lib/secrets/clone.ts';
import { cloneAuditDrafts } from '../../../../daemon/lib/secrets/clone-audit.ts';

/**
 * BLOCKER 3b of the review of #4121: what a copy that stopped part-way leaves in the security log, written through the REAL
 * `AuditLog` (its fold window and its kept store), not a recorder. Gate folds failed rows of one kind from one actor within 60
 * seconds whatever their subject, so a row marked `failed` could swallow every account the copy had filed.
 */

class Journal implements AuditJournalPort {
  readonly lines: { record: AuditRecord; store: AuditStore }[] = [];
  async append(record: AuditRecord, store: AuditStore, _rotation: AuditRotation = 'rotate'): Promise<boolean> {
    this.lines.push({ record, store });
    return true;
  }
  async recent() {
    return { records: [], kept: [], keptTotal: 0, unreadable: 0 };
  }
}

const IMPORT = 'fy_secret_import_AAAAAAAAAAAAAAAAAAAAAA' as SecretImportId;
const PEER = 'fyd_peer' as DaemonId;
const HANDLES = Array.from({ length: 30 }, (_, at) => `ACCOUNT_NUMBER_${String(at).padStart(2, '0')}`);

function log() {
  const journal = new Journal();
  const ms = Date.UTC(2026, 11, 22, 12);
  const audit = new AuditLog({
    journal,
    clock: { now: () => new Date(ms).toISOString(), nowMs: () => ms },
    failures: () => undefined,
  });
  return { audit, journal };
}

const partWay: CloneAuditRecord = {
  direction: 'import',
  importId: IMPORT,
  peer: PEER,
  secrets: 0,
  accounts: HANDLES,
  accountsSkipped: 0,
  seeds: false,
  secretsNotConfirmed: ['API_KEY', 'DB_PASSWORD'],
  incomplete: true,
};

describe('what a copy that stopped part-way leaves in the security log', () => {
  it('names all 30 filed accounts, each as succeeded, and the summary, with an earlier failed row a few seconds before', async () => {
    const { audit, journal } = log();
    // Another failed host `secrets.changed` row, less than 60 s earlier: the row a failed summary used to fold into.
    await audit.record({
      event: auditKind('secrets.changed'),
      actor: { kind: 'host' },
      subject: 'EARLIER',
      outcome: 'failed',
      detail: { action: 'import-create' },
    });

    for (const draft of cloneAuditDrafts(partWay)) await audit.record(draft);

    const lines = journal.lines.map(line => line.record);
    for (const handle of HANDLES) {
      const row = lines.find(line => line.subject === handle);
      should(row).not.equal(undefined);
      should(row?.outcome).equal('succeeded');
      should(row?.detail).match({ action: 'clone-import', importId: IMPORT, account: true });
    }
    const summary = lines.find(line => line.subject === IMPORT);
    should(summary).not.equal(undefined);
    should(summary?.outcome).equal('succeeded');
    should(summary?.detail).match({
      action: 'clone-import',
      incomplete: true,
      accounts: 30,
      secrets: 0,
      secretsNotConfirmed: 2,
    });
    should(JSON.stringify(lines)).containEql('API_KEY');
  });

  it('names as many whole secret names as fit one record, then how many more', () => {
    const many = Array.from({ length: 40 }, (_, at) => `SECRET_NUMBER_${String(at).padStart(2, '0')}`);

    const [summary] = cloneAuditDrafts({ ...partWay, secretsNotConfirmed: many });

    const text = String(summary?.detail?.notConfirmed);
    should(text.length).belowOrEqual(160);
    should(text.startsWith('SECRET_NUMBER_00,SECRET_NUMBER_01,')).equal(true);
    should(text).match(/,\+\d+$/u);
    should(text).not.match(/SECRET_NUMBER_\d?,/u);
    should(summary?.detail).match({ secretsNotConfirmed: 40, held: 'none' });
  });

  it('records accounts that could not be confirmed by name and count, with no account rows', () => {
    const drafts = cloneAuditDrafts({
      direction: 'import',
      importId: IMPORT,
      peer: PEER,
      secrets: 0,
      seeds: true,
      accountsNotConfirmed: ['GITHUB', 'GOOGLE'],
      secretsNotConfirmed: ['API_KEY'],
      incomplete: true,
    });

    should(drafts.length).equal(1);
    should(drafts[0]?.outcome).equal('succeeded');
    should(drafts[0]?.detail).match({
      incomplete: true,
      seeds: true,
      accountsNotConfirmed: 2,
      unconfirmedAccounts: 'GITHUB,GOOGLE',
      notConfirmed: 'API_KEY',
    });
  });

  it('writes a full copy exactly as before: the summary and 30 accounts', async () => {
    const { audit, journal } = log();
    const { incomplete: _incomplete, secretsNotConfirmed: _names, ...full } = partWay;

    for (const draft of cloneAuditDrafts({ ...full, secrets: 2 })) await audit.record(draft);

    should(journal.lines.length).equal(31);
    should(journal.lines.every(line => line.record.outcome === 'succeeded')).equal(true);
    should(journal.lines.map(line => line.record.subject).filter(subject => HANDLES.includes(subject ?? ''))).deepEqual(
      HANDLES,
    );
  });
});
