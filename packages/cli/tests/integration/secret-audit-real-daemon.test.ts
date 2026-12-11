import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * On a REAL daemon, a secret put and a secret delete each reach the audit log (`GET /v1/audit`) by name, and no value is
 * ever logged. The audit write is told after the answer, so a read waits for the record instead of assuming it is
 * there. (Which routes MUST record is enumerated from the route table in the Gate audited-route test.)
 */
setDefaultTimeout(180_000);
const VALUE = 'fake-secret-value-for-audit-test';
let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon([]);
});
afterAll(async () => {
  await daemon?.dispose();
});

interface AuditEntry {
  readonly event: string;
  readonly subject?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}
const auditText = async (): Promise<string> => (await daemon.call('GET', '/v1/audit')).text;

async function waitForRecord(action: string): Promise<AuditEntry> {
  for (let attempt = 0; attempt < 80; attempt++) {
    const view = JSON.parse(await auditText()) as { kept: AuditEntry[]; records: AuditEntry[] };
    const found = [...view.kept, ...view.records].find(
      entry => entry.event === 'secrets.changed' && entry.detail?.action === action,
    );
    if (found !== undefined) return found;
    await Bun.sleep(50);
  }
  throw new Error(`no secrets.changed record with action ${action} reached the audit log`);
}

test('a put and a delete each leave a secrets.changed record, and no value is ever logged', async () => {
  expect((await daemon.call('POST', '/v1/secrets', { name: 'AUDIT_PROBE', value: VALUE })).status).toBe(200);
  expect((await waitForRecord('put')).detail?.name).toBe('AUDIT_PROBE');

  const removed = await daemon.call('DELETE', '/v1/secrets/AUDIT_PROBE');
  expect(removed.status, removed.text).toBe(200);
  const deleted = await waitForRecord('delete');
  expect(deleted.subject).toBe('AUDIT_PROBE');
  expect(deleted.detail?.name).toBe('AUDIT_PROBE');

  expect(await auditText()).not.toContain(VALUE);
});
