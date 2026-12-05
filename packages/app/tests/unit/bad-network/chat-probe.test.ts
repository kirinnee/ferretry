/** THE CHAT ROWS' ARITHMETIC: how long the sent words were off screen, and how the receipt words read. The browser part is measured, not unit-tested. */
import { describe, expect, test } from 'bun:test';
import { goneTime, labelSequence } from '../../realworld/bad-network/chat-probe.ts';

describe('time the sent words were off screen', () => {
  test('words that never left cost nothing', () => {
    const frames = [0, 16, 32, 48].map(at => ({ at, shown: true }));
    expect(goneTime(frames, 64)).toBe(0);
  });

  test('before the words first showed is not "gone": only a vanishing after they showed counts', () => {
    const frames = [
      { at: 0, shown: false },
      { at: 100, shown: false },
      { at: 200, shown: true },
      { at: 300, shown: true },
    ];
    expect(goneTime(frames, 400)).toBe(0);
  });

  test('the gap between the frame that lost them and the frame that has them again is charged', () => {
    const frames = [
      { at: 0, shown: true },
      { at: 100, shown: true },
      { at: 116, shown: false },
      { at: 4116, shown: false },
      { at: 4132, shown: true },
    ];
    expect(goneTime(frames, 5000)).toBe(4016);
  });

  test('the sum stops at the ledger tick, and a gap that runs past it is cut there', () => {
    const frames = [
      { at: 0, shown: true },
      { at: 100, shown: false },
      { at: 900, shown: true },
    ];
    expect(goneTime(frames, 500)).toBe(400);
  });
});

describe('receipt words, in order', () => {
  test('each change once, a repeat not again', () => {
    expect(labelSequence([{ label: 'Sending' }, { label: 'Sending' }, { label: 'Delivered' }])).toBe(
      'Sending → Delivered',
    );
  });

  test('a send that never showed a receipt says so, never a blank', () => {
    expect(labelSequence([])).toBe('no receipt was shown');
  });
});

describe('the chat tables', () => {
  test('every row keeps its four cells, and names the file it came from', async () => {
    const { renderChatTables } = await import('../../realworld/bad-network/chat-tables.ts');
    const { cellCount } = await import('../../realworld/bad-network/results.ts');
    const table = renderChatTables(
      {
        A: {
          sendLabels: { kind: 'text', values: ['Sending | then | Delivered'], failures: [] },
          sendShown: { kind: 'ms', values: [4100, 5200], failures: ['the chat did not open in 142 s'] },
        },
      },
      'chat-before-results.json',
    );
    const rows = table.split('\n').filter(line => line.startsWith('| 6'));
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(cellCount(row)).toBe(4);
      expect(row).toContain('chat-before-results.json');
    }
    expect(table).toContain('1 failed');
  });
});
