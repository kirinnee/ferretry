import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '@ferretry/std';
import type { SyncRecord } from '../../../contract/sync.ts';
import { diffJson, jsonBytes, VersionedObjects } from '../../../contract/sync-log.ts';

/** The value, or a failed test that says it was missing. */
const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('expected a value');
  return value;
};

/** A world of documents the test changes, and the engine reading it. */
function world(options: { keep?: number; maxObjects?: number; fit?: boolean } = {}) {
  const documents = new Map<string, JsonValue>();
  const reads: string[] = [];
  const objects = new VersionedObjects(
    id => {
      reads.push(id);
      return documents.get(id);
    },
    {
      epoch: 7,
      ...(options.keep === undefined ? {} : { keep: options.keep }),
      ...(options.maxObjects === undefined ? {} : { maxObjects: options.maxObjects }),
      ...(options.fit === true
        ? { fit: (document: JsonValue, max: number) => ({ page: { cut: jsonBytes(document) > max }, more: true }) }
        : {}),
    },
  );
  return { documents, reads, objects };
}

describe('diffJson', () => {
  test('the same instance and equal primitives say nothing; a changed one is added whole', () => {
    const row = { a: 1 };
    expect(diffJson(row, row)).toEqual([]);
    expect(diffJson(1, 1)).toEqual([]);
    expect(diffJson(1, 2)).toEqual([{ op: 'add', path: '', value: 2 }]);
    expect(diffJson({ a: 1 }, [1])).toEqual([{ op: 'add', path: '', value: [1] }]);
    expect(diffJson([1], [1, 2])).toEqual([{ op: 'add', path: '', value: [1, 2] }]);
    expect(diffJson(null, { a: 1 })).toEqual([{ op: 'add', path: '', value: { a: 1 } }]);
  });

  test('objects diff member by member: adds, nested changes and removes, with escaped pointers', () => {
    expect(diffJson({ keep: 1, gone: 2, nest: { x: 1, y: 2 } }, { keep: 1, fresh: 3, nest: { x: 9, y: 2 } })).toEqual([
      { op: 'remove', path: '/gone' },
      { op: 'add', path: '/fresh', value: 3 },
      { op: 'add', path: '/nest/x', value: 9 },
    ]);
    expect(diffJson({ 'a/b': 1, 'c~d': 1 }, { 'a/b': 2, 'c~d': 2 })).toEqual([
      { op: 'add', path: '/a~1b', value: 2 },
      { op: 'add', path: '/c~0d', value: 2 },
    ]);
  });
});

describe('VersionedObjects', () => {
  test('an object the owner does not have has no head, snapshot or followers', () => {
    const { objects } = world();
    expect(objects.head('t:none')).toBeUndefined();
    expect(objects.snapshot('t:none', 100)).toBeUndefined();
    expect(objects.follow('t:none', () => {})()).toBeUndefined();
    expect(objects.has('t:none')).toBe(false);
    expect(objects.since('t:none', { epoch: 7, seq: 1 }, 5)).toBeUndefined();
  });

  test('a first read holds the document at a version in the data epoch, and refresh makes one record per change', () => {
    const { documents, objects } = world();
    documents.set('t:a', { n: 1 });
    const first = must(objects.head('t:a'));
    expect(first.epoch).toBe(7);
    expect(objects.snapshot('t:a', 1000)).toEqual({ version: first, page: { n: 1 }, more: false });

    documents.set('t:a', { n: 2 });
    objects.refresh('t:a');
    const head = must(objects.head('t:a'));
    expect(head).toEqual({ epoch: 7, seq: first.seq + 1 });
    expect(objects.since('t:a', first, 10)).toEqual([
      { version: head, change: { op: 'patch', patch: [{ op: 'add', path: '/n', value: 2 }] } },
    ]);
    // Nothing moved: no record.
    objects.refresh('t:a');
    expect(objects.head('t:a')).toEqual(head);
  });

  test('refresh costs nothing for an object nobody read', () => {
    const { documents, reads, objects } = world();
    documents.set('t:a', { n: 1 });
    objects.refresh('t:a');
    expect(reads).toEqual([]);
    expect(objects.held()).toEqual([]);
  });

  test('followers hear each record in order; a cancelled or throwing one does not stop the others', () => {
    const { documents, objects } = world();
    documents.set('t:a', { n: 1 });
    const heard: SyncRecord[] = [];
    const cancel = objects.follow('t:a', record => heard.push(record));
    objects.follow('t:a', () => {
      throw new Error('a follower failed');
    });
    const quiet: SyncRecord[] = [];
    objects.follow('t:a', record => quiet.push(record))();
    documents.set('t:a', { n: 2 });
    objects.refresh('t:a');
    documents.set('t:a', { n: 3 });
    objects.refresh('t:a');
    expect(heard.map(record => record.version.seq - must(heard[0]).version.seq)).toEqual([0, 1]);
    expect(quiet).toEqual([]);
    cancel();
    documents.set('t:a', { n: 4 });
    objects.refresh('t:a');
    expect(heard).toHaveLength(2);
  });

  test('since refuses what it cannot honour: another epoch, ahead of the head, or older than what is kept', () => {
    const { documents, objects } = world({ keep: 2 });
    documents.set('t:a', { n: 0 });
    const start = must(objects.head('t:a'));
    // No record yet and `from` is not the head.
    expect(objects.since('t:a', { epoch: 7, seq: start.seq - 1 }, 5)).toBeUndefined();
    for (const n of [1, 2, 3]) {
      documents.set('t:a', { n });
      objects.refresh('t:a');
    }
    const head = must(objects.head('t:a'));
    expect(objects.since('t:a', { epoch: 8, seq: head.seq - 1 }, 5)).toBeUndefined();
    expect(objects.since('t:a', { epoch: 7, seq: head.seq + 1 }, 5)).toBeUndefined();
    // Only the last two records are kept: the first change is gone, so a resume from the start cannot be honoured.
    expect(objects.since('t:a', start, 5)).toBeUndefined();
    expect(objects.since('t:a', { epoch: 7, seq: head.seq - 2 }, 5)).toHaveLength(2);
    expect(objects.since('t:a', { epoch: 7, seq: head.seq - 2 }, 1)).toHaveLength(1);
    expect(objects.since('t:a', head, 5)).toEqual([]);
  });

  test('a document that is gone ends as a remove of the whole value and is forgotten; its return starts above every old version', () => {
    const { documents, objects } = world();
    documents.set('t:a', { n: 1 });
    const before = must(objects.head('t:a'));
    const heard: SyncRecord[] = [];
    objects.follow('t:a', record => heard.push(record));
    documents.delete('t:a');
    objects.refresh('t:a');
    expect(heard.map(record => record.change)).toEqual([{ op: 'patch', patch: [{ op: 'remove', path: '' }] }]);
    expect(objects.has('t:a')).toBe(false);
    expect(objects.head('t:a')).toBeUndefined();

    documents.set('t:a', { n: 2 });
    const back = must(objects.head('t:a'));
    expect(back.seq).toBeGreaterThan(must(heard[0]).version.seq);
    expect(back.seq).toBeGreaterThan(before.seq);
  });

  test('a snapshot that does not fit is cut by the owner, or refused when it has no way to cut', () => {
    const plain = world();
    plain.documents.set('t:a', { text: 'x'.repeat(200) });
    expect(plain.objects.snapshot('t:a', 50)).toBeUndefined();
    expect(plain.objects.snapshot('t:a', 500)?.more).toBe(false);

    const fitted = world({ fit: true });
    fitted.documents.set('t:a', { text: 'x'.repeat(200) });
    expect(fitted.objects.snapshot('t:a', 50)?.page).toEqual({ cut: true });
    expect(fitted.objects.snapshot('t:a', 50)?.more).toBe(true);
  });

  test('the least recently used unfollowed object is forgotten when the engine is full; a followed one never is', () => {
    const { documents, objects } = world({ maxObjects: 2 });
    for (const id of ['t:a', 't:b', 't:c', 't:d']) documents.set(id, { id });
    objects.follow('t:a', () => {});
    objects.head('t:b');
    objects.head('t:c');
    expect(objects.held()).toEqual(['t:a', 't:c']);
    // Reading b again moves it to the newest: c is the one to go.
    objects.head('t:b');
    objects.head('t:a');
    expect(objects.held()).toEqual(['t:b', 't:a']);
    objects.head('t:d');
    expect(objects.has('t:a')).toBe(true);
    expect(objects.has('t:d')).toBe(true);
  });

  test('the object just read stays held even when everything else is followed', () => {
    const { documents, objects } = world({ maxObjects: 1 });
    documents.set('t:a', { id: 'a' });
    documents.set('t:b', { id: 'b' });
    objects.follow('t:a', () => {});
    expect(objects.head('t:b')).toBeDefined();
    expect(objects.has('t:b')).toBe(true);
  });

  test('resync gives a follower a record that is not the next version (so it is answered with a reset), moved or not, and a resumer none it can use', () => {
    const { documents, objects } = world();
    documents.set('t:a', { n: 1 });
    const first = must(objects.head('t:a'));
    const heard: SyncRecord[] = [];
    objects.follow('t:a', record => heard.push(record));
    objects.resync('t:a');
    expect(heard).toHaveLength(1);
    expect(must(heard[0]).version).toEqual({ epoch: 7, seq: first.seq + 2 });
    expect(must(heard[0]).change).toEqual({ op: 'patch', patch: [{ op: 'add', path: '', value: { n: 1 } }] });
    // A device resuming from before the burned version cannot be handed records: the engine answers it with a reset.
    expect(objects.since('t:a', first, 10)).toBeUndefined();
    expect(objects.snapshot('t:a', 1000)).toEqual({ version: must(objects.head('t:a')), page: { n: 1 }, more: false });
    // The document moved as well: the one record carries the new document.
    documents.set('t:a', { n: 2 });
    objects.resync('t:a');
    expect(must(heard[1]).change).toEqual({ op: 'patch', patch: [{ op: 'add', path: '', value: { n: 2 } }] });
  });

  test('resync of a document that is gone forgets it, and of one nobody holds does nothing', () => {
    const { documents, objects } = world();
    objects.resync('t:none');
    expect(objects.has('t:none')).toBe(false);
    documents.set('t:a', { n: 1 });
    objects.head('t:a');
    const heard: SyncRecord[] = [];
    objects.follow('t:a', record => heard.push(record));
    documents.delete('t:a');
    objects.resync('t:a');
    expect(objects.has('t:a')).toBe(false);
    expect(must(heard[0]).change).toEqual({ op: 'patch', patch: [{ op: 'remove', path: '' }] });
  });
});
