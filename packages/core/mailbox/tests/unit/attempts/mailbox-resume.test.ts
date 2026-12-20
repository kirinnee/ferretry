import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import {
  parseSessionId,
  SendRetypeWithheld,
  type LedgerRecord,
  type SendLedger,
  type SendSettlement,
} from '../../../contract/index.ts';
import { MailboxResumes } from '../../../daemon/lib/attempts/mailbox-resume.ts';

const ferret = parseSessionId('invented-ferret');
const at = instantFromEpochMs(1800000000000);
function world() {
  let row: LedgerRecord | undefined = {
    sendId: 'invented-send',
    message: 'Invented words.',
    owner: 'mailbox',
    untyped: true,
    acceptedAt: at,
    acceptedTurn: 0,
    path: 'direct',
    fate: 'accepted',
  };
  let fail = false;
  let vanish = false;
  let late = false;
  const writes: SendSettlement[] = [];
  const ledger = {
    list: async () => (row === undefined ? [] : [row]),
    settle: async (_id: string, _send: string, patch: SendSettlement) => {
      if (fail) throw new Error('invented disk failure');
      if (vanish) return undefined;
      if (late) row = { ...row!, fate: 'delivered' };
      writes.push(patch);
      row = { ...row!, ...patch };
      return row;
    },
  } as unknown as SendLedger;
  const resumes = new MailboxResumes({ ledger, clock: { now: () => at } });
  return {
    resumes,
    writes,
    change: (patch: Partial<LedgerRecord>) => {
      row = { ...row!, ...patch };
    },
    missing: () => {
      row = undefined;
    },
    fail: () => {
      fail = true;
    },
    vanish: () => {
      vanish = true;
    },
    late: () => {
      late = true;
    },
    row: () => row,
  };
}

test('a stale automatic look cannot queue a retype behind the first resumed delivery', async () => {
  const w = world();
  let called = 0;
  await w.resumes.insideLane(ferret, 'invented-send', async () => {
    await expect(
      w.resumes.retry(ferret, 'invented-send', async () => {
        called += 1;
      }),
    ).rejects.toBeInstanceOf(SendRetypeWithheld);
    expect(await w.resumes.retry(ferret, 'another-send', async () => 'ordinary')).toBe('ordinary');
  });
  await w.resumes.retry(ferret, 'invented-send', async () => {
    called += 1;
  });
  expect(called).toBe(1);
});

test('the first-byte permission rechecks owner and untyped status, and a duplicate hook writes once', async () => {
  const w = world();
  await w.resumes.insideLane(ferret, 'invented-send', async resume => {
    await resume.beforeBytes({ matchText: 'Invented pointer.' });
    await resume.beforeBytes({ matchText: 'Must not replace the real pointer.' });
  });
  expect(w.writes).toHaveLength(1);
  expect(w.writes[0]?.matchText).toBe('Invented pointer.');
  const stale = world();
  await stale.resumes.insideLane(ferret, 'invented-send', async resume => {
    stale.change({ fate: 'cancelled' });
    await expect(resume.beforeBytes({})).rejects.toThrow('no longer grants');
  });
  expect(stale.writes).toEqual([]);
});

test('a failed or vanished first-byte write never grants physical permission', async () => {
  for (const failure of ['throw', 'missing'] as const) {
    const w = world();
    if (failure === 'throw') w.fail();
    else w.vanish();
    await expect(
      w.resumes.insideLane(ferret, 'invented-send', async resume => await resume.beforeBytes({})),
    ).rejects.toThrow();
    expect(w.writes).toEqual([]);
  }
});

test('resume metadata retains daemon, sender, reply, attachment and passive facts without a user flag', async () => {
  const w = world();
  w.change({
    senderKind: 'daemon',
    by: { kind: 'ferretry', feature: 'Warden' },
    from: 'invented-sender',
    fromName: 'Invented Sender',
    replyExpected: true,
    attachmentIds: ['invented-file'],
    passiveBlock: '\nInvented notice.',
    passiveNotices: ['invented-notice'],
  });
  await w.resumes.insideLane(ferret, 'invented-send', async resume => {
    expect(resume.request).toMatchObject({
      sendId: 'invented-send',
      senderSessionId: 'invented-sender',
      notice: true,
      warden: true,
      replyExpected: true,
      attachmentIds: ['invented-file'],
      by: { kind: 'ferretry', feature: 'Warden' },
    });
    expect(resume.words).toEqual({ text: 'Invented words.', fromName: 'Invented Sender' });
    expect(resume.carry).toEqual({ block: '\nInvented notice.', notices: ['invented-notice'] });
    expect(resume.request).not.toHaveProperty('force');
    expect(resume.request).not.toHaveProperty('resume');
  });
  w.missing();
  expect(await w.resumes.insideLane(ferret, 'invented-send', async () => 'must not run')).toBeUndefined();
});

test('a verdict published between the read and mark is never moved backwards and grants no bytes', async () => {
  const w = world();
  w.late();
  await expect(
    w.resumes.insideLane(ferret, 'invented-send', async resume => await resume.beforeBytes({})),
  ).rejects.toThrow('could not be marked');
  expect(w.row()?.fate).toBe('delivered');
  expect(w.writes[0]).not.toHaveProperty('fate');
});
