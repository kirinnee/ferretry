import { expect, test } from 'bun:test';
import { paneHoldOf, readHarnessQueue } from '../../../../daemon/lib/tmux/composer-screen.ts';

for (const hidden of ['  +3 more', '  + 3 more', '  3 more messages'])
  test(`a shortened Codex queue cannot prove an unseen message absent: ${hidden.trim()}`, () => {
    const frame = `Invented assistant output.\n• Queued follow-up inputs\n  ↳ Invented visible message.\n${hidden}\n› `;
    expect(readHarnessQueue(frame)).toEqual({ entries: ['Invented visible message.'], complete: false });
    expect(paneHoldOf(frame, {}, 'Invented hidden message.', false)).toBe('unknown');
    expect(paneHoldOf(frame, {}, 'Invented visible message.', false)).toBe('queue');
  });

test('an all-hidden Codex queue is incomplete too', () => {
  const frame = 'Invented output.\n• Queued follow-up inputs\n  +3 more\n› ';
  expect(readHarnessQueue(frame).complete).toBe(false);
  expect(paneHoldOf(frame, {}, 'Invented hidden message.', false)).toBe('unknown');
});

test('a Codex queue longer than the bounded reading window is unknown beyond the shown entries', () => {
  const frame = `Invented output.\n• Queued follow-up inputs\n${Array.from({ length: 35 }, (_, at) => `  ↳ Invented entry ${at}.`).join('\n')}\n› `;
  expect(readHarnessQueue(frame).complete).toBe(false);
  expect(paneHoldOf(frame, {}, 'Invented entry 0.', false)).toBe('unknown');
  expect(paneHoldOf(frame, {}, 'Invented entry 34.', false)).toBe('queue');
});

test('a clipped queue may hide every entry head, or the header above its more marker', () => {
  const wrapped = `• Queued follow-up inputs\n  ↳ Invented hidden entry.\n${'    Invented wrapped continuation.\n'.repeat(35)}› `;
  expect(readHarnessQueue(wrapped).complete).toBe(false);
  expect(paneHoldOf(wrapped, {}, 'Invented hidden entry.', false)).toBe('unknown');
  expect(readHarnessQueue('  +3 more\n› ').complete).toBe(false);
});

test('an intact Codex queue proves absent, and a historical more line does not describe a queue', () => {
  const complete = 'Invented output.\n• Queued follow-up inputs\n  ↳ Invented visible message.\n› ';
  expect(readHarnessQueue(complete).complete).toBe(true);
  expect(paneHoldOf(complete, {}, 'Invented absent message.', false)).toBe('absent');
  const history = '  +3 more\nInvented assistant output.\n› ';
  expect(readHarnessQueue(history)).toEqual({ entries: [], complete: true });
});
