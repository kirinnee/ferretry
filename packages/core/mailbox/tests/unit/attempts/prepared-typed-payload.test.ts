import { expect, test } from 'bun:test';
import type { FerretTurnAuthor } from '@ferretry/core-ferrets/contract';
import { parseSessionId, turnFileInstruction, type LedgerRecord } from '../../../contract/index.ts';
import { preparedTypedPayload } from '../../../daemon/lib/attempts/typed-payload.ts';
import { wordKey } from '../../../daemon/lib/attempts/words.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';

function world() {
  const id = parseSessionId('invented-recipient');
  let row: LedgerRecord | undefined = {
    sendId: 'invented-send',
    owner: 'tail',
    acceptedAt: '2026-12-20T00:00:00.000Z',
    acceptedTurn: 0,
    path: 'native-inline',
    fate: 'accepted',
    message: 'Invented original prose.',
    senderKind: 'agent',
    fromName: 'Invented Sender',
    passiveBlock: '\nInvented daemon notice.',
  };
  const entry: SendEntry = { sendId: 'invented-send', text: row.message, order: ['typed'], attempts: [] };
  const documents: Array<{ text: string; by: FerretTurnAuthor | undefined }> = [];
  let writable = true;
  let direct = false;
  const pointer = turnFileInstruction('/invented/turns/turn-001.md');
  const prepare = preparedTypedPayload(
    {
      list: async () => (row === undefined ? [] : [row]),
      revise: async (_id, _sendId, patch) => {
        if (!writable || row === undefined) return undefined;
        row = { ...row, ...patch };
        return row;
      },
    },
    async (_id, text, by) => {
      documents.push({ text, by });
      return { path: direct ? 'direct' : 'turn-file', typed: direct ? text : pointer, turn: 1 };
    },
    async text => text.replace('Invented', '[masked]'),
  );
  return {
    id,
    entry,
    pointer,
    prepare,
    documents,
    row: () => row,
    change: (patch: Partial<LedgerRecord>) => {
      row = row === undefined ? undefined : { ...row, ...patch };
    },
    missing: () => {
      row = undefined;
    },
    noWrite: () => {
      writable = false;
    },
    direct: () => {
      direct = true;
    },
  };
}

test('the prepared typed bytes are the reserved pointer, its masked fingerprint is separate, and the document retains prose and author', async () => {
  const w = world();
  const payload = await w.prepare(w.id, w.entry);
  expect(payload).toEqual({ text: w.pointer, matchWords: wordKey(w.pointer) });
  expect(w.documents).toEqual([
    { text: 'Invented original prose.\nInvented daemon notice.', by: { kind: 'ferret', name: 'Invented Sender' } },
  ]);
  expect(w.row()).toMatchObject({
    path: 'turn-file',
    matchText: w.pointer,
    turn: 1,
    message: 'Invented original prose.',
  });
});

test('restart after Main reserves the pointer reuses it before the attempt has saved typedText', async () => {
  const w = world();
  const first = await w.prepare(w.id, w.entry);
  expect(await w.prepare(w.id, JSON.parse(JSON.stringify(w.entry)) as SendEntry)).toEqual(first);
  expect(w.documents).toHaveLength(1);
});

test('inline typed payload keeps raw bytes and its real turn, but matches only the masked words', async () => {
  const w = world();
  w.direct();
  w.change({ by: { kind: 'ferretry', feature: 'Invented Feature' } });
  const payload = await w.prepare(w.id, w.entry);
  expect(payload.text).toBe('Invented original prose.\nInvented daemon notice.');
  expect(payload.matchWords).toBe(wordKey('[masked] original prose.\nInvented daemon notice.'));
  expect(w.documents[0]?.by).toEqual({ kind: 'ferretry', feature: 'Invented Feature' });
  expect(await w.prepare(w.id, w.entry)).toEqual(payload);
  expect(w.documents).toHaveLength(1);
});

for (const state of ['missing', 'mailbox', 'cancelled'] as const)
  test(`a ${state} row cannot reserve or return typed bytes`, async () => {
    const w = world();
    if (state === 'missing') w.missing();
    else if (state === 'mailbox') w.change({ owner: 'mailbox' });
    else w.change({ fate: 'cancelled' });
    await expect(w.prepare(w.id, w.entry)).rejects.toThrow('no longer owns');
    expect(w.documents).toEqual([]);
  });

test('a failed Main pointer write never returns bytes for a hand', async () => {
  const w = world();
  w.noWrite();
  await expect(w.prepare(w.id, w.entry)).rejects.toThrow('could not be reserved');
  expect(w.row()?.path).toBe('native-inline');
});

for (const senderKind of ['human', 'agent'] as const)
  test(`a ${senderKind} without a name never acquires a guessed document author`, async () => {
    const w = world();
    w.change({ senderKind, fromName: undefined });
    await w.prepare(w.id, w.entry);
    expect(w.documents[0]?.by).toEqual(senderKind === 'agent' ? { kind: 'ferret' } : undefined);
  });
