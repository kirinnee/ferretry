import { expect, test } from 'bun:test';
import { parseSessionId, type LedgerRecord, type SendLedger } from '../../../contract/index.ts';
import { MailboxResumes } from '../../../daemon/lib/attempts/mailbox-resume.ts';

function world() {
  const ferret = parseSessionId('invented-ferret');
  let row: LedgerRecord = {
    sendId: 'invented-send',
    message: 'Invented words.',
    owner: 'mailbox',
    untyped: true,
    acceptedAt: '2026-12-20T00:00:00.000Z',
    acceptedTurn: 0,
    path: 'direct',
    fate: 'accepted',
  };
  let local = true;
  let writes = 0;
  let reads = 0;
  const ledger = {
    list: async () => [row],
    settle: async (_ferret: string, _send: string, patch: Partial<LedgerRecord>) => {
      writes += 1;
      row = { ...row, ...patch };
      return row;
    },
  } as unknown as SendLedger;
  const resumes = new MailboxResumes({
    ledger,
    clock: { now: () => row.acceptedAt },
    local: async () => {
      reads += 1;
      return local;
    },
  });
  return {
    ferret,
    resumes,
    remote: () => {
      local = false;
    },
    writes: () => writes,
    reads: () => reads,
  };
}

test('a remote ferret never enters the local first-delivery resume', async () => {
  const w = world();
  w.remote();
  let physical = 0;
  expect(
    await w.resumes.insideLane(w.ferret, 'invented-send', async resume => {
      await resume.beforeBytes({});
      physical += 1;
    }),
  ).toBeUndefined();
  expect(physical).toBe(0);
  expect(w.writes()).toBe(0);
});

test('moving remote after lane entry revokes the first-byte permission before the durable mark', async () => {
  const w = world();
  let physical = 0;
  await expect(
    w.resumes.insideLane(w.ferret, 'invented-send', async resume => {
      w.remote();
      await resume.beforeBytes({});
      physical += 1;
    }),
  ).rejects.toThrow('local');
  expect(physical).toBe(0);
  expect(w.writes()).toBe(0);
  expect(w.reads()).toBe(2);
});
