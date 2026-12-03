import { describe, it } from 'bun:test';
import should from 'should';
import {
  MAX_REQUEST_RECEIPTS,
  REQUEST_RECEIPT_LIFETIME_MS,
  requestKey,
  stampMutation,
  withReceipt,
} from '../../../../daemon/lib/agenda/request-receipts.ts';
import { emptyAgendaLedger, parseAgendaLedger } from '../../../../daemon/lib/agenda/state-machine.ts';
import type { AgendaMutation } from '../../../../daemon/lib/agenda/state-machine.ts';

const NOW = '2026-12-03T10:00:00.000Z';
const KEY = 'a'.repeat(64);
const stamp = (id: string) => ({ id, key: KEY });

describe('the receipts a board keeps', () => {
  it('should keep the newest 512 and drop the oldest past that', () => {
    // Arrange — 512 receipts, a minute apart, the newest last
    let held = {};
    for (let index = 0; index < MAX_REQUEST_RECEIPTS; index += 1) {
      held = withReceipt(held, stamp(`r-${String(index)}`), new Date(Date.parse(NOW) + index * 60_000).toISOString());
    }

    // Act
    const next = withReceipt(held, stamp('r-new'), new Date(Date.parse(NOW) + 600 * 60_000).toISOString());

    // Assert
    should(Object.keys(held)).have.length(MAX_REQUEST_RECEIPTS);
    should(Object.keys(next)).have.length(MAX_REQUEST_RECEIPTS);
    should(next).have.property('r-new');
    should(next).not.have.property('r-0');
    should(next).have.property('r-1');
  });

  it('should drop a receipt older than seven days', () => {
    // Arrange
    const old = withReceipt({}, stamp('old'), NOW);
    const later = new Date(Date.parse(NOW) + REQUEST_RECEIPT_LIFETIME_MS + 1).toISOString();

    // Act
    const next = withReceipt(old, stamp('new'), later);

    // Assert
    should(Object.keys(next)).deepEqual(['new']);
  });

  it('should hold nothing but the id, a fingerprint and an instant', () => {
    // Act
    const held = withReceipt({}, stamp('r-1'), NOW);

    // Assert
    should(held).deepEqual({ 'r-1': { key: KEY, at: NOW } });
  });

  it('should write the receipt into the ledger of a mutation that changed it, and into no other', () => {
    // Arrange
    const ledger = emptyAgendaLedger('s1', NOW);
    const mutation = (changed: boolean, change: 'answered' | 'unchanged'): AgendaMutation => ({
      ok: true,
      changed,
      change,
      ledger,
      snapshot: {} as never,
    });
    const changed = (): AgendaMutation => mutation(true, 'answered');
    const unchanged = mutation(false, 'unchanged');
    const refused: AgendaMutation = { ok: false, error: { code: 'ask_changed', message: 'no' } };

    // Act / Assert
    const stamped = stampMutation(changed(), stamp('r-1'), NOW);
    should(stamped.ok && stamped.ledger.requests).deepEqual({ 'r-1': { key: KEY, at: NOW } });
    should(stampMutation(unchanged, stamp('r-1'), NOW)).equal(unchanged);
    should(stampMutation(refused, stamp('r-1'), NOW)).equal(refused);
  });

  it('should keep the FIRST receipt of an id', () => {
    // Arrange
    const first = stampMutation(
      { ok: true, changed: true, change: 'answered', ledger: emptyAgendaLedger('s1', NOW), snapshot: {} as never },
      stamp('r-1'),
      NOW,
    );

    // Act
    const second = first.ok ? stampMutation(first, { id: 'r-1', key: 'b'.repeat(64) }, NOW) : first;

    // Assert
    should(second.ok && second.ledger.requests?.['r-1']?.key).equal(KEY);
  });

  it('should read back from the ledger document, and refuse a ledger whose receipts are not receipts', () => {
    // Arrange
    const base = JSON.parse(JSON.stringify(emptyAgendaLedger('s1', NOW))) as Record<string, unknown>;

    // Act
    const read = parseAgendaLedger({ ...base, requests: { 'r-1': { key: KEY, at: NOW } } }, 's1');
    const bad = parseAgendaLedger({ ...base, requests: { 'r-1': { key: 'short', at: NOW } } }, 's1');

    // Assert
    should(read?.requests).deepEqual({ 'r-1': { key: KEY, at: NOW } });
    should(bad).be.null();
  });

  it('should fingerprint a request by what it says, not by the order it says it in', () => {
    // Assert
    should(requestKey(['s1', 'host', { a: 1, b: 2 }])).equal(requestKey(['s1', 'host', { b: 2, a: 1 }]));
    should(requestKey(['s1', 'host', { a: 1 }])).not.equal(requestKey(['s1', 'host', { a: 2 }]));
    should(requestKey(['s1', 'host', { a: 1 }])).not.equal(requestKey(['s1', 'device', { a: 1 }]));
  });
});
