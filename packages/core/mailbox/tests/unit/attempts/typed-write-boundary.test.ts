import { expect, test } from 'bun:test';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import { rig, send } from './support.ts';

const payload = { text: 'Invented reserved pointer.', matchWords: wordKey('Invented reserved pointer.') };

test('a ready typed hand commits one prepared record and the payload-bearing handed record before its port call', async () => {
  const r = rig({ prepareTyped: async () => payload, processIdentity: async () => 'invented-process' });
  let beforePort: readonly SendEntry[] = [];
  r.port.onRequest = () => {
    beforePort = [...r.store.writes];
  };
  try {
    await send(r, 'invented-send', ['typed']);
    expect(beforePort.map(entry => entry.attempts.at(-1)?.phase)).toEqual(['prepared', 'handed']);
    expect(beforePort[0]?.attempts.at(-1)?.typedText).toBeUndefined();
    expect(beforePort[1]).toMatchObject({
      words: payload.matchWords,
      attempts: [{ phase: 'handed', typedText: payload.text, typedWords: payload.matchWords }],
    });
    expect(r.port.requests).toHaveLength(1);
    expect(r.port.requests[0]?.text).toBe(payload.text);
  } finally {
    r.ledger.dispose();
  }
});

test('an unknown identity persists the enriched prepared payload and reuses it when identity becomes known', async () => {
  let identity: string | undefined;
  let prepared = 0;
  const r = rig({
    prepareTyped: async () => {
      prepared += 1;
      return payload;
    },
    processIdentity: async () => identity,
  });
  try {
    expect((await send(r, 'invented-held', ['typed'])).state).toBe('held');
    expect(r.store.entries.get('invented-held')).toMatchObject({
      words: payload.matchWords,
      attempts: [{ phase: 'prepared', typedText: payload.text, typedWords: payload.matchWords }],
    });
    expect(r.port.requests).toHaveLength(0);
    const writesWhileHeld = r.store.writes.length;
    await r.ledger.release();
    expect(r.store.writes).toHaveLength(writesWhileHeld);
    expect(prepared).toBe(1);
    identity = 'invented-process';
    await r.ledger.release();
    expect(prepared).toBe(1);
    expect(r.port.requests).toHaveLength(1);
    expect(r.port.requests[0]?.text).toBe(payload.text);
  } finally {
    r.ledger.dispose();
  }
});

for (const blocked of ['gate', 'owner'] as const)
  test(`${blocked} returns before selecting a typed payload and never hands bytes`, async () => {
    let prepared = 0;
    const r = rig({
      prepareTyped: async () => {
        prepared += 1;
        return payload;
      },
      ...(blocked === 'owner' ? { beforeHand: async () => false } : {}),
    });
    if (blocked === 'gate') r.open = false;
    try {
      expect((await send(r, 'invented-held', ['typed'])).state).toBe('held');
      expect(prepared).toBe(0);
      expect(r.store.entries.get('invented-held')?.attempts.at(-1)?.phase).toBe('prepared');
      expect(r.port.requests).toHaveLength(0);
    } finally {
      r.ledger.dispose();
    }
  });
