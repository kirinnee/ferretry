import { describe, expect, spyOn, test } from 'bun:test';
import type { AgendaItem } from '@ferretry/core-asks/contract';
import app from '../../../../app/index.ts';
import { newCopyKey, seal, unseal } from '../../../../app/features/offline-copy/copy-crypto.ts';
import { MemoryCopyStore } from '../../../../app/features/offline-copy/copy-store.ts';
import { nextReadStamp } from '../../../../app/lib/read-stamp.ts';
import { OfflineCopy, offlineCopy } from '../../../../app/features/offline-copy/offline-copy.ts';
import { offlineCopyLine, pstClock } from '../../../../app/features/offline-copy/pst-clock.ts';
import { COPY_ITEMS, type CopiedItem, selectItems } from '../../../../app/features/offline-copy/select-items.ts';
import { AgendaOutbox } from '../../../../app/features/outbox/agenda-outbox.ts';

const item = (id: string, extra: Record<string, unknown> = {}): AgendaItem =>
  ({
    id,
    source: 'agent-raised',
    sourceRef: null,
    subject: `Ask ${id}`,
    why: `Because ${id}.`,
    waitingSince: '2026-12-03T20:00:00.000Z',
    howToResolve: 'Answer it.',
    raisedBy: 'agent',
    raisedBySession: 'x',
    raisedByName: null,
    ...extra,
  }) as AgendaItem;

const copied = (id: string): CopiedItem => ({
  ferretId: 'f1',
  id,
  title: `Ask ${id}`,
  body: 'Because.',
  options: ['Ship', 'Hold'],
  status: 'open',
  updatedAt: '2026-12-03T20:00:00.000Z',
});

describe('the agenda offline copy: the seal', () => {
  test('a sealed body opens with its key and its binding, and with nothing else', async () => {
    const key = await newCopyKey();
    const sealed = await seal(key, 'ship the release', 'agenda-offline\u0000studio');
    expect(await unseal(key, sealed, 'agenda-offline\u0000studio')).toBe('ship the release');
    expect(await unseal(key, sealed, 'agenda-offline\u0000laptop')).toBeNull();
    expect(await unseal(await newCopyKey(), sealed, 'agenda-offline\u0000studio')).toBeNull();
    // Not stored as readable text.
    expect(new TextDecoder().decode(sealed.data)).not.toContain('ship the release');
  });

  test('the key is not extractable: no script can read its bytes back', async () => {
    const key = await newCopyKey();
    expect(key.extractable).toBe(false);
    await expect(globalThis.crypto.subtle.exportKey('raw', key)).rejects.toBeDefined();
  });
});

describe('the agenda offline copy: what it keeps', () => {
  test('keeps an open owner-turn item as words only, rebuilt field by field', () => {
    const [only] = selectItems(
      new Map([
        [
          'f1',
          [
            item('A1', {
              askVersion: 3,
              ask: { kind: 'multiple-choice', options: [{ label: 'Ship', description: 'now' }, { label: 'Hold' }] },
              revisions: [{ previous: { subject: 'an older wording' } }],
              history: [{ kind: 'replied' }],
              answers: [{ does: 'choose', label: 'Ship' }],
            }),
          ],
        ],
      ]),
    );
    expect(only).toEqual({
      ferretId: 'f1',
      id: 'A1',
      title: 'Ask A1',
      body: 'Because A1.',
      options: ['Ship', 'Hold'],
      status: 'open',
      updatedAt: '2026-12-03T20:00:00.000Z',
    });
    const text = JSON.stringify(only);
    for (const never of ['older wording', 'history', 'answers', 'revisions', 'description', 'now']) {
      expect(text).not.toContain(never);
    }
  });

  test('never keeps an input card, a parked item or an item on the ferret’s turn', () => {
    const kept = selectItems(
      new Map([
        [
          'f1',
          [
            item('A1', { kind: 'input', subject: 'vault target' }),
            item('A2', { parked: { reason: 'snoozed', at: '2026-12-03T21:00:00.000Z' } }),
            item('A3', { waitingOn: 'ferret' }),
            item('A4', { notice: true }),
            item('A5'),
          ],
        ],
      ]),
    );
    expect(kept.map(entry => `${entry.id}:${entry.status}`).sort()).toEqual(['A4:notice', 'A5:open']);
    expect(JSON.stringify(kept)).not.toContain('vault target');
  });

  test(`keeps at most ${COPY_ITEMS} items, newest first`, () => {
    const many = Array.from({ length: COPY_ITEMS + 20 }, (_, index) =>
      item(`A${index + 1}`, { waitingSince: new Date(Date.UTC(2026, 11, 3, 0, index)).toISOString() }),
    );
    const kept = selectItems(new Map([['f1', many]]));
    expect(kept).toHaveLength(COPY_ITEMS);
    expect(kept[0]?.id).toBe(`A${COPY_ITEMS + 20}`);
  });
});

describe('the agenda offline copy: the store', () => {
  test('saves, reads back and says when, and a wipe leaves nothing (key included)', async () => {
    const store = new MemoryCopyStore();
    const copy = new OfflineCopy({ store, now: () => 1_000 });
    await copy.save('studio', [copied('A1')]);
    expect(await copy.read('studio')).toEqual({ items: [copied('A1')], savedAt: 1_000 });
    expect(await copy.read('laptop')).toBeNull();
    await copy.wipe('studio');
    expect(await copy.read('studio')).toBeNull();
    expect(store.size()).toBe(0);
  });

  test('says whether it wrote: not when a wipe lands while the row is being put, nor when the store fails', async () => {
    const store = new MemoryCopyStore();
    const copy = new OfflineCopy({ store });
    const put = store.put.bind(store);
    store.put = async row => {
      await put(row);
      await copy.wipe('studio');
    };
    expect(await copy.save('studio', [copied('A1')])).toBe(false);
    expect(store.size()).toBe(0);

    store.put = async () => {
      throw new Error('disk full');
    };
    expect(await copy.save('studio', [copied('A1')])).toBe(false);
  });

  test('a wipe that lands while a save is sealing leaves nothing behind', async () => {
    const store = new MemoryCopyStore();
    const copy = new OfflineCopy({ store });
    const saving = copy.save('studio', [copied('A1')]);
    await copy.wipe('studio');
    await saving;
    expect(store.size()).toBe(0);
  });

  test('an empty list is a copy too: "nothing was waiting" is a fact worth keeping', async () => {
    const copy = new OfflineCopy({ store: new MemoryCopyStore(), now: () => 5 });
    await copy.save('studio', []);
    expect(await copy.read('studio')).toEqual({ items: [], savedAt: 5 });
  });
});

describe('the agenda offline copy: Pacific time', () => {
  test('is read in PST, never UTC', () => {
    // 23:42 UTC on 3 Dec is 3:42 PM in Los Angeles.
    const at = Date.UTC(2026, 11, 3, 23, 42);
    expect(pstClock(at)).toBe('3:42 PM');
    expect(offlineCopyLine(at)).toBe('Offline copy, as of 3:42 PM');
  });
});

describe('the agenda offline copy: the wipe paths, through the shell’s own hooks', () => {
  test('the person’s own unpair wipes the copy AND the answer outbox', async () => {
    await offlineCopy().save('studio-unpair', [copied('A1')]);
    const wipeOutbox = spyOn(AgendaOutbox.prototype, 'wipe');
    try {
      await app.shell.forget?.('studio-unpair');
      expect(await offlineCopy().read('studio-unpair')).toBeNull();
      expect(wipeOutbox).toHaveBeenCalledWith('studio-unpair');
    } finally {
      wipeOutbox.mockRestore();
    }
  });

  test('a 4403 refusal wipes the copy and NEVER the answer outbox', async () => {
    await offlineCopy().save('studio-refused', [copied('A1')]);
    const wipeOutbox = spyOn(AgendaOutbox.prototype, 'wipe');
    try {
      expect(typeof app.shell.refused).toBe('function');
      await app.shell.refused?.('studio-refused');
      expect(await offlineCopy().read('studio-refused')).toBeNull();
      expect(wipeOutbox).not.toHaveBeenCalled();
    } finally {
      wipeOutbox.mockRestore();
    }
  });
});

describe('the agenda offline copy: a refused machine', () => {
  test('saves nothing for a refused machine until a live read lands again, and tells a listener about each wipe', async () => {
    const copy = new OfflineCopy({ store: new MemoryCopyStore() });
    const wiped: string[] = [];
    const stop = copy.onWipe(id => wiped.push(id));
    await copy.save('studio', [copied('A1')]);

    await copy.refuse('studio');
    expect(wiped).toEqual(['studio']);
    expect(await copy.read('studio')).toBeNull();

    // A save from a read that began before the refusal (a roll-up completing in the same tick) leaves nothing behind,
    // and says so.
    const before = nextReadStamp();
    await copy.refuse('studio');
    expect(await copy.save('studio', [copied('A2')], before)).toBe(false);
    expect(await copy.save('studio', [copied('A2')])).toBe(false);
    expect(await copy.read('studio')).toBeNull();

    // A read that began after it lands: the machine accepts this device again.
    expect(await copy.save('studio', [copied('A3')], nextReadStamp())).toBe(true);
    expect((await copy.read('studio'))?.items.map(entry => entry.id)).toEqual(['A3']);
    expect(await copy.save('studio', [copied('A4')], before)).toBe(true);

    stop();
    await copy.wipe('studio');
    expect(wiped).toEqual(['studio', 'studio']);
  });

  test('the person’s own unpair forgets a refusal along with the copy', async () => {
    const copy = new OfflineCopy({ store: new MemoryCopyStore() });
    await copy.refuse('studio');
    await copy.wipe('studio');
    await copy.save('studio', [copied('A1')]);
    expect((await copy.read('studio'))?.items.map(entry => entry.id)).toEqual(['A1']);
  });
});
