import { describe, it } from 'bun:test';
import should from 'should';
import {
  MAX_REQUEST_RECEIPTS,
  parseRequestReceipts,
  receiptFor,
  REQUEST_RECEIPT_LIFETIME_MS,
  type RequestReceipts,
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
    let held: RequestReceipts = [];
    for (let index = 0; index < MAX_REQUEST_RECEIPTS; index += 1) {
      held = withReceipt(held, stamp(`r-${String(index)}`), new Date(Date.parse(NOW) + index * 60_000).toISOString());
    }

    // Act
    const next = withReceipt(held, stamp('r-new'), new Date(Date.parse(NOW) + 600 * 60_000).toISOString());

    // Assert
    const ids = (receipts: RequestReceipts) => receipts.map(each => each.id);
    should(held).have.length(MAX_REQUEST_RECEIPTS);
    should(next).have.length(MAX_REQUEST_RECEIPTS);
    should(ids(next)).containEql('r-new');
    should(ids(next)).not.containEql('r-0');
    should(ids(next)).containEql('r-1');
  });

  it('should drop a receipt older than seven days', () => {
    // Arrange
    const old = withReceipt([], stamp('old'), NOW);
    const later = new Date(Date.parse(NOW) + REQUEST_RECEIPT_LIFETIME_MS + 1).toISOString();

    // Act
    const next = withReceipt(old, stamp('new'), later);

    // Assert
    should(next.map(each => each.id)).deepEqual(['new']);
  });

  it('should hold nothing but the id, a fingerprint and an instant', () => {
    // Act
    const held = withReceipt([], stamp('r-1'), NOW);

    // Assert
    should(held).deepEqual([{ id: 'r-1', key: KEY, at: NOW }]);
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
    should(stamped.ok && stamped.ledger.requests).deepEqual([{ id: 'r-1', key: KEY, at: NOW }]);
    should(stampMutation(unchanged, stamp('r-1'), NOW)).equal(unchanged);
    should(stampMutation(refused, stamp('r-1'), NOW)).equal(refused);
  });

  it('should hold ONE receipt per id, however the id is spelled', () => {
    // Arrange — names a record keyed by id would lose (__proto__) or answer from its prototype (constructor, toString)
    const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'plain'];
    let held: RequestReceipts = [];

    // Act
    for (const name of names) held = withReceipt(held, stamp(name), NOW);
    held = withReceipt(held, { id: '__proto__', key: 'b'.repeat(64) }, NOW);

    // Assert
    should(held.map(each => each.id).toSorted()).deepEqual([...names].toSorted());
    for (const name of names) should(receiptFor(held, name, NOW)?.id).equal(name);
    should(receiptFor(held, '__proto__', NOW)?.key).equal('b'.repeat(64));
    should(receiptFor([], 'constructor', NOW)).be.undefined();
    should(receiptFor(held, 'valueOf', NOW)).be.undefined();
  });

  it('should read a receipt only inside its age: a quiet board treats an older id as a new one', () => {
    // Arrange
    const held = withReceipt([], stamp('r-1'), NOW);
    const edge = new Date(Date.parse(NOW) + REQUEST_RECEIPT_LIFETIME_MS).toISOString();
    const past = new Date(Date.parse(NOW) + REQUEST_RECEIPT_LIFETIME_MS + 1).toISOString();

    // Assert
    should(receiptFor(held, 'r-1', edge)?.id).equal('r-1');
    should(receiptFor(held, 'r-1', past)).be.undefined();
  });

  it('should read back from the ledger document, and refuse a ledger whose receipts are not receipts', () => {
    // Arrange
    const base = JSON.parse(JSON.stringify(emptyAgendaLedger('s1', NOW))) as Record<string, unknown>;

    // Act
    const read = parseAgendaLedger({ ...base, requests: [{ id: '__proto__', key: KEY, at: NOW }] }, 's1');
    const bad = parseAgendaLedger({ ...base, requests: [{ id: 'r-1', key: 'short', at: NOW }] }, 's1');

    // Assert
    should(read?.requests).deepEqual([{ id: '__proto__', key: KEY, at: NOW }]);
    should(bad).be.null();
    should(parseRequestReceipts(undefined)).be.undefined();
  });

  it('should fingerprint a request by what it says, not by the order it says it in', () => {
    // Assert
    should(requestKey(['s1', 'host', { a: 1, b: 2 }])).equal(requestKey(['s1', 'host', { b: 2, a: 1 }]));
    should(requestKey(['s1', 'host', { a: 1 }])).not.equal(requestKey(['s1', 'host', { a: 2 }]));
    should(requestKey(['s1', 'host', { a: 1 }])).not.equal(requestKey(['s1', 'device', { a: 1 }]));
  });
});
