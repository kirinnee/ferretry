import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonDraftStore } from '../../../../app/composer/drafts.ts';
import { showBox } from '../../../../app/composer/instant-send.ts';
import { late } from '../../../../app/composer/late-words.ts';
import { daemonConnection, daemonFerretKey, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { savingLate, wordsToBox } from '../../../../app/queue/late-edit.ts';
import { QueueActionError } from '../../../../app/queue/send-queue.ts';

const row = { daemonId: 'd-late', ferretId: 's-late' };
const scope = daemonFerretScope(daemonConnection(row.daemonId), row.ferretId);
afterEach(() => late.clear());

/** A store over a page's own storage, as the browser's is. */
const deviceStore = (): DaemonDraftStore => {
  const held = new Map<string, string>();
  return new DaemonDraftStore({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  });
};

const failing = (kind: 'typed' | 'unknown' | 'other') => async (): Promise<never> => {
  throw new QueueActionError('The reason.', kind);
};

describe('an edit that comes too late', () => {
  test('hands the new words over and says where they are', async () => {
    for (const kind of ['typed', 'unknown'] as const) {
      let turns = 0;
      const error = await savingLate(failing(kind), () => {
        turns += 1;
        return true;
      }).catch((reason: unknown) => reason);
      expect(turns).toBe(1);
      expect(error).toMatchObject({ kind, message: 'The reason. Your new words are in the message box.' });
    }
  });

  test('claims nothing when there were no new words, and hands nothing over when nothing was changed or all went well', async () => {
    expect(savingLate(failing('typed'), () => false)).rejects.toMatchObject({ message: 'The reason.' });
    const never = (): boolean => {
      throw new Error('not asked');
    };
    expect(savingLate(failing('other'), never)).rejects.toMatchObject({ message: 'The reason.' });
    expect(await savingLate(async () => 'saved', never)).toBe('saved');
  });

  test('the words are kept on this device for a box that is not on screen, and stand behind what is there, never over it', () => {
    const store = deviceStore();
    expect(wordsToBox(row, 'new words', store)).toBe(true);
    expect(store.load(scope)).toBe('new words');
    // Remembered until the box has met the machine's draft, which could win over words that were only saved.
    expect(late.get(daemonFerretKey(scope))?.words).toBe('new words');
    store.save(scope, 'a text begun earlier');
    expect(wordsToBox(row, 'more words', store)).toBe(true);
    expect(store.load(scope)).toBe('a text begun earlier\n\nmore words');

    let shown = 'half a message';
    const gone = showBox(scope, {
      read: () => shown,
      write: text => {
        shown = text;
      },
    });
    expect(wordsToBox(row, 'other words', store)).toBe(true);
    gone();
    expect(shown).toBe('half a message\n\nother words');
    expect(store.load(scope)).toBe(shown);
  });

  test('no new words, nothing in the box', () => {
    const store = deviceStore();
    expect(wordsToBox(row, undefined, store)).toBe(false);
    expect(wordsToBox(row, '', store)).toBe(false);
    expect(store.load(scope)).toBe('');
  });
});
