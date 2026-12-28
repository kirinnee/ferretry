import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import { asksHalf } from '../../support/daemon/asks-half.ts';

/**
 * A notice about a rule is not an act of the owner's: it must never start a stopped ferret. The daemon says so by writing `hold: true`
 * into the outbox row the drainer reads, and this row looks at that row after the REAL wiring (the daemon's routes, its rules service,
 * its `tell`) took an owner's removal. Take the option out of the daemon's wiring and this row is red.
 */
const ME = 'f-me' as FerretId;
const KEY = 'POST /v1/ferrets/:ferretId/agenda-rules';

test('the owner removes a rule: the notice for the ferret is queued HELD, so it never starts a stopped ferret', async () => {
  const half = await asksHalf();
  try {
    const me = { ferretId: ME };
    const added = await half.call(
      KEY,
      me,
      { action: 'add', words: 'stop asking me before small fixes' },
      ferretStanding(ME),
    );
    expect(added.status).toBe(200);
    const dropped = await half.call(KEY, me, { action: 'drop', id: 'R1' }, ownerStanding('cli'));
    expect(dropped.status).toBe(200);
    // Read from outside and only once the half is STOPPED (its work is settled): a second connection beside a live worker locks the file.
    await half.stop();
    const db = new Database(half.databasePath(), { readonly: true });
    try {
      const rows = db.query('SELECT effect_id, payload FROM outbox').all() as { effect_id: string; payload: string }[];
      const told = rows.filter(row => row.effect_id.startsWith('tell:asks:'));
      expect(told).toHaveLength(1);
      expect(JSON.parse(told[0]?.payload ?? '{}')).toMatchObject({ ferret: 'f-me', hold: true });
      expect(JSON.parse(told[0]?.payload ?? '{}').text).toContain('The owner removed your rule R1');
    } finally {
      db.close();
    }
  } finally {
    await half.close();
  }
});
