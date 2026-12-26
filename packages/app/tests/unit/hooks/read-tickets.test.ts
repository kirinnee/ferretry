/** `readTickets`: the one rule for which answer a screen draws when several reads of one list are on their way. */
import { describe, expect, test } from 'bun:test';
import { readTickets } from '../../../src/hooks/read-tickets.ts';

describe('readTickets', () => {
  test('a first read that lands before the event read draws, and the event read after it draws too', () => {
    const tickets = readTickets();
    const first = tickets.start();
    const event = tickets.start();
    expect(tickets.land(first)).toBe(true);
    expect(tickets.land(event)).toBe(true);
  });

  test('an older answer that comes late is dropped, a newer one that came first is never overwritten', () => {
    const tickets = readTickets();
    const first = tickets.start();
    const event = tickets.start();
    expect(tickets.land(event)).toBe(true);
    expect(tickets.land(first)).toBe(false);
  });

  test('a read that fails never calls land: the number it took changes nothing, the first read still draws', () => {
    const tickets = readTickets();
    const first = tickets.start();
    tickets.start(); // the event read, which failed: nothing lands
    expect(tickets.land(first)).toBe(true);
  });

  test('an answer draws once', () => {
    const tickets = readTickets();
    const one = tickets.start();
    expect(tickets.land(one)).toBe(true);
    expect(tickets.land(one)).toBe(false);
  });

  test('a read that starts over retires every read numbered below it, whether or not it landed yet', () => {
    const tickets = readTickets();
    const old = tickets.start();
    const again = tickets.start({ restart: true });
    expect(tickets.land(old)).toBe(false);
    expect(tickets.land(again)).toBe(true);
    // A read begun after the restart is not retired by it.
    const later = tickets.start();
    expect(tickets.land(later)).toBe(true);
  });
});
