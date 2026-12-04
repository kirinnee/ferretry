import { describe, expect, test } from 'bun:test';
import { newCopyKey, seal, unseal } from '../../../../app/features/offline-copy/copy-crypto.ts';
import { MemoryCopyStore } from '../../../../app/features/offline-copy/copy-store.ts';
import { OfflineCopy } from '../../../../app/features/offline-copy/offline-copy.ts';
import { offlineCopyLine, pstClock } from '../../../../app/features/offline-copy/pst-clock.ts';
import {
  COPY_FERRETS,
  COPY_MESSAGES,
  entryOfCopy,
  selectCopy,
  withoutRenderBlocks,
} from '../../../../app/features/offline-copy/select-copy.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const say = (id: string, text: string, kind: 'user' | 'assistant' = 'assistant'): TranscriptEntry => ({
  id,
  kind,
  text,
});

describe('the seal', () => {
  test('encrypts and decrypts a round trip; a wrong binding or key opens nothing', async () => {
    const key = await newCopyKey();
    const sealed = await seal(key, 'hello there', 'd\u0000f');
    expect(new TextDecoder().decode(sealed.data)).not.toContain('hello');
    expect(await unseal(key, sealed, 'd\u0000f')).toBe('hello there');
    expect(await unseal(key, sealed, 'd\u0000other')).toBeNull();
    expect(await unseal(await newCopyKey(), sealed, 'd\u0000f')).toBeNull();
  });

  test('the key is non-extractable: no script can read its bytes back', async () => {
    const key = await newCopyKey();
    expect(key.extractable).toBe(false);
    await expect(globalThis.crypto.subtle.exportKey('raw', key)).rejects.toBeDefined();
  });
});

describe('what is kept', () => {
  test('only plain user and assistant words: no tools, ledger rows, images, peers, events or fy-render blocks', () => {
    const entries: TranscriptEntry[] = [
      say('a', 'hello'),
      say('b', 'fine', 'user'),
      { id: 't', kind: 'tool', text: 'ls output', tools: [] },
      { id: 'l', kind: 'ledger', text: 'unsent words typed on this device' },
      { id: 'n', kind: 'notice', text: 'bookkeeping', alert: true },
      { id: 's', kind: 'system', text: 'task finished' },
      { id: 'c', kind: 'command', text: '/model' },
      { id: 'p', kind: 'user', text: 'from a teammate', peer: { agent: 'x' } as never },
      { id: 'i', kind: 'user', text: 'look', images: [{ handle: { recordOffset: 1, recordLength: 9, ordinal: 0 } }] },
      say('r', 'before\n```fy-render\nkind: html\n---\n<b>x</b>\n```\nafter'),
      say('only-render', '```fy-render\nkind: svg\n---\n<svg/>\n```'),
    ];
    expect(selectCopy(entries).map(message => [message.id, message.text])).toEqual([
      ['a', 'hello'],
      ['b', 'fine'],
      ['i', 'look'],
      ['r', 'before\n\nafter'],
    ]);
  });

  test('fy-render blocks, closed or not, never survive', () => {
    expect(withoutRenderBlocks('x\n~~~fy-render a\nbody\n~~~\ny')).toBe('x\n\ny');
    expect(withoutRenderBlocks('x\n```fy-render\nnever closed')).toBe('x');
    expect(withoutRenderBlocks('```js\nkeep\n```')).toBe('```js\nkeep\n```');
  });

  test('keeps the newest 50 messages, oldest first', () => {
    const entries = Array.from({ length: 80 }, (_, n) => say(`m${n}`, `text ${n}`));
    const kept = selectCopy(entries);
    expect(kept).toHaveLength(COPY_MESSAGES);
    expect(kept[0]?.id).toBe('m30');
    expect(kept.at(-1)?.id).toBe('m79');
    expect(entryOfCopy(kept[0] as never)).toEqual({ id: 'm30', kind: 'assistant', text: 'text 30' });
  });
});

describe('the offline copy', () => {
  const make = (now = () => 1_000) => {
    const store = new MemoryCopyStore();
    return { store, copy: new OfflineCopy({ store, now }) };
  };

  test('reads back what it saved, sealed on the way (the store never holds the words)', async () => {
    const { store, copy } = make(() => 5_000);
    await copy.save('d1', 'f1', [{ id: 'a', role: 'assistant', text: 'secret-looking words' }]);
    expect(await copy.read('d1', 'f1')).toEqual({
      messages: [{ id: 'a', role: 'assistant', text: 'secret-looking words' }],
      savedAt: 5_000,
    });
    const [row] = await store.rows('d1');
    expect(new TextDecoder().decode(row?.data)).not.toContain('secret-looking');
    expect(await copy.read('d1', 'nope')).toBeNull();
    expect(await copy.read('d2', 'f1')).toBeNull();
  });

  test('keeps only the ten most recent ferrets of a machine', async () => {
    let clock = 0;
    const { store, copy } = make(() => ++clock);
    for (let n = 0; n < 12; n += 1) await copy.save('d1', `f${n}`, [{ id: 'a', role: 'user', text: `t${n}` }]);
    const rows = await store.rows('d1');
    expect(rows).toHaveLength(COPY_FERRETS);
    expect(await copy.read('d1', 'f0')).toBeNull();
    expect(await copy.read('d1', 'f11')).not.toBeNull();
  });

  test('wipe deletes a machine’s rows and key and leaves another machine’s copy', async () => {
    const { store, copy } = make();
    await copy.save('d1', 'f1', [{ id: 'a', role: 'user', text: 'one' }]);
    await copy.save('d2', 'f1', [{ id: 'a', role: 'user', text: 'two' }]);
    await copy.wipe('d1');
    expect(await copy.read('d1', 'f1')).toBeNull();
    expect(await store.key('d1')).toBeUndefined();
    expect(await copy.read('d2', 'f1')).not.toBeNull();
    await copy.wipe('d2');
    expect(store.size()).toBe(0);
  });

  test('a save that was sealing when the wipe landed leaves nothing behind', async () => {
    const { store, copy } = make();
    const pending = copy.save('d1', 'f1', [{ id: 'a', role: 'user', text: 'late' }]);
    await copy.wipe('d1');
    await pending;
    expect(store.size()).toBe(0);
  });

  test('two saves at once seal under ONE key', async () => {
    const { copy } = make();
    await Promise.all([
      copy.save('d1', 'f1', [{ id: 'a', role: 'user', text: 'one' }]),
      copy.save('d1', 'f2', [{ id: 'b', role: 'user', text: 'two' }]),
    ]);
    expect((await copy.read('d1', 'f1'))?.messages[0]?.text).toBe('one');
    expect((await copy.read('d1', 'f2'))?.messages[0]?.text).toBe('two');
  });
});

describe('the "as of" line', () => {
  test('is Pacific time, as 3:42 PM', () => {
    expect(pstClock(Date.UTC(2026, 11, 4, 23, 42))).toBe('3:42 PM');
    expect(offlineCopyLine(Date.UTC(2026, 11, 4, 23, 42))).toBe('Offline copy, as of 3:42 PM');
  });
});
