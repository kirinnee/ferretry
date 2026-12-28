import { describe, expect, test } from 'bun:test';
import type { AttachmentView, DraftItem as SharedDraftItem } from '../../../../contract/index.ts';
import { DaemonCallError } from '@ferretry/app';
import { type CallHandler, fakeClient } from '../../../support/app/fake-client.ts';
import type { Instant } from '@ferretry/std';
import { useState } from 'react';
import {
  SHARED_LOCATION_ID,
  type SharedComposerItems,
  useSharedComposerItems,
} from '../../../../app/composer/composer-shared-items.ts';
import type { LocationDraft } from '@ferretry/app';
import type { PendingAttachment } from '../../../../app/composer/pending-attachments.tsx';
import type { SharedDraft, SharedDraftRemoteUpload } from '../../../../app/composer/use-shared-draft.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { daemonFerretScope } from '../../../../app/composer/seam.ts';
import { ensureDom } from '@ferretry/app/testing';
ensureDom();
import { render, run, runAsync } from '@ferretry/app/testing';
import { settleUntil } from '@ferretry/app/testing';

const daemon = daemonConnection('items');

const view = (id: string, filename = `${id}.png`, mime = 'image/png'): AttachmentView => ({
  id,
  filename,
  mime,
  size: 2048,
  sha256: 'a'.repeat(64),
  createdAt: '2026-11-01T00:00:00.000Z' as Instant,
});

const entry = (localId: string, status: PendingAttachment['status'], attached?: AttachmentView): PendingAttachment => ({
  localId,
  file: new File([new Uint8Array([1])], attached?.filename ?? `${localId}.png`, { type: 'image/png' }),
  status,
  ...(attached === undefined ? {} : { view: attached }),
});

const photo = (id: string, name = `${id}.png`, mime = 'image/png'): SharedDraftItem => ({
  kind: 'attachment',
  id,
  name,
  mime,
  bytes: 2048,
});

const settle = async (): Promise<void> =>
  await runAsync(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });

/**
 * The composer's view of the world, every piece of it under the test's hand: the shared draft's items
 * (as every device agrees on them), this device's attachment entries, its place, and the session.
 */
const mount = (
  options: {
    readonly entries?: readonly PendingAttachment[];
    readonly items?: readonly SharedDraftItem[];
    readonly uploads?: readonly SharedDraftRemoteUpload[];
    readonly call?: CallHandler;
    readonly onAlready?: (existingName: string) => void;
    readonly onMoved?: (moved: { readonly name: string; readonly from: number; readonly to: number }) => void;
  } = {},
) => {
  const client = fakeClient(options.call);
  const changes: { add?: readonly SharedDraftItem[]; remove?: readonly string[] }[] = [];
  const reported: (readonly string[])[] = [];
  const removedLocally: string[] = [];
  const urls = { made: 0, revoked: [] as string[] };
  const world: {
    items?: SharedComposerItems;
    setItems?: (items: readonly SharedDraftItem[]) => void;
    setEntries?: (entries: readonly PendingAttachment[]) => void;
    setUploads?: (uploads: readonly SharedDraftRemoteUpload[]) => void;
    setSession?: (sessionId: string) => void;
    location?: LocationDraft | null;
    setLocation?: (location: LocationDraft | null) => void;
  } = {};
  const Composer = () => {
    const [items, setItems] = useState(options.items ?? []);
    const [entries, setEntries] = useState(options.entries ?? []);
    const [uploads, setUploads] = useState(options.uploads ?? []);
    const [sessionId, setSession] = useState('s1');
    const [location, setLocation] = useState<LocationDraft | null>(null);
    Object.assign(world, { setItems, setEntries, setUploads, setSession, location, setLocation });
    const shared = {
      items,
      uploads,
      changeItems: change => {
        changes.push(change);
        setItems(current => [
          ...current.filter(item => !(change.remove ?? []).includes(item.id)),
          ...(change.add ?? []).filter(
            item => !current.some(existing => existing.id === item.id && !(change.remove ?? []).includes(item.id)),
          ),
        ]);
      },
      reportUploading: names => reported.push(names),
    } as Pick<SharedDraft, 'items' | 'uploads' | 'changeItems' | 'reportUploading'> as SharedDraft;
    world.items = useSharedComposerItems({
      client,
      scope: daemonFerretScope(daemon, sessionId),
      shared,
      attachments: {
        entries,
        readyIds: entries.flatMap(each => (each.status === 'ready' && each.view !== undefined ? [each.view.id] : [])),
        remove: gone => {
          removedLocally.push(gone.localId);
          setEntries(current => current.filter(each => each.localId !== gone.localId));
        },
      },
      location,
      setLocation,
      ...(options.onAlready === undefined ? {} : { onAlready: options.onAlready }),
      ...(options.onMoved === undefined ? {} : { onMoved: options.onMoved }),
      urls: {
        create: () => `blob:preview-${++urls.made}`,
        revoke: url => urls.revoked.push(url),
      },
    });
    return null;
  };
  const root = render(<Composer />);
  const items = (): SharedComposerItems => {
    if (world.items === undefined) throw new Error('not rendered');
    return world.items;
  };
  return { world, items, changes, reported, removedLocally, urls, root };
};

const mountWithAlready = (told: string[], options: Parameters<typeof mount>[0] = {}) =>
  mount({ ...options, onAlready: name => told.push(name) });

const download = (id: string) => ({ attachment: view(id), base64: 'aGk=' });

describe('useSharedComposerItems', () => {
  test("puts this device's finished upload into the shared draft, once", async () => {
    const { world, changes, root } = mount({ entries: [entry('l1', 'uploading')] });
    await settle();
    expect(changes).toEqual([]);

    run(() => world.setEntries?.([entry('l1', 'ready', view('att_1'))]));
    await settle();

    expect(changes).toEqual([{ add: [photo('att_1')] }]);
    run(() => root.unmount());
  });

  test("shows another device's files as chips, with the daemon's copy as the picture, and sends them too", async () => {
    // Arrange
    const asked: string[] = [];
    const { items, root, urls, world } = mount({
      entries: [entry('l1', 'ready', view('mine'))],
      items: [photo('mine'), photo('theirs', 'screenshot.png'), photo('doc', 'notes.pdf', 'application/pdf')],
      call: async call => {
        asked.push(`${call.route} ${call.params.attachmentId}`);
        return download('theirs');
      },
    });
    await settleUntil(
      () => items().entries.some(each => each.objectUrl !== undefined),
      'the picture from the daemon',
      runAsync,
    );

    // Assert
    const remote = items().entries.filter(each => each.localId.startsWith('shared:'));
    expect(remote.map(each => [each.file.name, each.size, each.objectUrl])).toEqual([
      ['screenshot.png', 2048, 'blob:preview-1'],
      ['notes.pdf', 2048, undefined],
    ]);
    // Only the picture is fetched for a preview.
    expect(asked).toEqual(['GET /v1/ferrets/:ferretId/attachments/:attachmentId theirs']);
    expect(items().attachmentIds).toEqual(['mine', 'theirs', 'doc']);

    // The picture is let go the moment its chip goes, not only when the composer does.
    run(() => world.setItems?.([photo('mine'), photo('doc', 'notes.pdf', 'application/pdf')]));
    await settle();
    expect(urls.revoked).toEqual(['blob:preview-1']);
    expect(items().entries.some(each => each.objectUrl !== undefined)).toBe(false);
    run(() => root.unmount());
  });

  test('a send names its files by the numbers the box shows, only when the store knows one by another name; two files of one number are settled the same way on every device', async () => {
    // The store gave back its FIRST name (picture-3-lamp.jpg) for a file this box calls picture-4-lamp.jpg.
    const lamp = entry('l1', 'ready', view('lamp', 'picture-3-lamp.jpg'));
    const asFour = { ...lamp, file: new File([new Uint8Array([1])], 'picture-4-lamp.jpg', { type: 'image/png' }) };
    const { items } = mount({ entries: [asFour], items: [photo('lamp', 'picture-4-lamp.jpg')] });
    await settle();
    expect(items().attachmentIds).toEqual(['lamp']);
    expect(items().attachmentNames).toEqual(['picture-4-lamp.jpg']);
    // Nothing to say when every name is the store's own.
    const same = mount({ entries: [entry('s1', 'ready', view('shed', 'picture-1-shed.png'))], items: [] });
    await settle();
    expect(same.items().attachmentNames).toBeUndefined();
    // Two devices added at once, both as 1: the draft's order decides, so the later file is 2 here and on the other device.
    const both = mount({
      entries: [entry('g', 'ready', view('gate', 'picture-1-gate.png'))],
      items: [photo('shed', 'picture-1-shed.png'), photo('gate', 'picture-1-gate.png')],
    });
    await settle();
    expect(
      both
        .items()
        .entries.map(each => each.file.name)
        .sort(),
    ).toEqual(['picture-1-shed.png', 'picture-2-gate.png']);
    expect(both.items().attachmentIds.length).toBe(2);
    expect(both.items().attachmentNames).toContain('picture-2-gate.png');
    // A fact once settled: the first picture is taken out and the other stays number 2 (the words may already say so), in the chip and in the send.
    both.world.setItems?.([photo('gate', 'picture-2-gate.png')]);
    await settle();
    expect(both.items().entries.map(each => each.file.name)).toEqual(['picture-2-gate.png']);
    expect(both.items().attachmentNames).toEqual(['picture-2-gate.png']);
  });

  test('the same file added again some seconds later, once the first is up and in the draft, is dropped as well', async () => {
    const told: string[] = [];
    const first = entry('v1', 'ready', view('clip', 'file-1-clip.mp4', 'video/mp4'));
    const m = mountWithAlready(told, { entries: [], items: [] });
    m.world.setEntries?.([first]);
    await settle();
    await settle();
    // The second copy goes up for a while (not ready), then is ready with the same content.
    const again = entry('v2', 'uploading');
    m.world.setEntries?.([first, again]);
    await settle();
    m.world.setEntries?.([first, entry('v2', 'ready', view('clip', 'file-2-clip.mp4', 'video/mp4'))]);
    await settle();
    await settle();
    expect(m.removedLocally).toEqual(['v2']);
    expect(told).toEqual(['file-1-clip.mp4']);
    expect(m.items().entries.length).toBe(1);
  });

  test('the same file twice while both go up: whichever ends first stays, the other goes, in either order; one chip, one number', async () => {
    const told: string[] = [];
    const m = mountWithAlready(told, { entries: [], items: [] });
    const up = (id: string) => entry(id, 'uploading');
    const done = (id: string, name: string) => entry(id, 'ready', view('clip', name, 'video/mp4'));
    // The SECOND ends first.
    m.world.setEntries?.([up('v1'), up('v2')]);
    await settle();
    m.world.setEntries?.([up('v1'), done('v2', 'file-2-clip.mp4')]);
    await settle();
    m.world.setEntries?.([done('v1', 'file-1-clip.mp4'), done('v2', 'file-2-clip.mp4')]);
    await settle();
    await settle();
    expect(m.removedLocally).toEqual(['v1']);
    expect(m.items().entries.length).toBe(1);
    expect(m.items().attachmentIds).toEqual(['clip']);
    // The FIRST ends first.
    const n = mountWithAlready([], { entries: [], items: [] });
    n.world.setEntries?.([up('w1'), up('w2')]);
    await settle();
    n.world.setEntries?.([done('w1', 'file-1-clip.mp4'), up('w2')]);
    await settle();
    n.world.setEntries?.([done('w1', 'file-1-clip.mp4'), done('w2', 'file-2-clip.mp4')]);
    await settle();
    await settle();
    expect(n.removedLocally).toEqual(['w2']);
    expect(n.items().entries.length).toBe(1);
    expect(n.items().attachmentIds).toEqual(['clip']);
  });

  test('a file this device already held when the chat is opened is its own, never "added again", even though the draft shows it', async () => {
    const told: string[] = [];
    const { removedLocally } = mountWithAlready(told, {
      entries: [entry('m1', 'ready', view('mine'))],
      items: [photo('mine')],
    });
    await settle();
    expect(removedLocally).toEqual([]);
    expect(told).toEqual([]);
  });

  test('a number settled before the chat was left is still that number when it is opened again: the draft names the file, the shelf may say an older number', async () => {
    const moved: string[] = [];
    // The shelf still says picture-1-gate (this device's file), the draft says it is number 2 beside picture-1-lamp.
    const { items } = mount({
      entries: [entry('g', 'ready', view('gate', 'picture-1-gate.png'))],
      items: [photo('lamp', 'picture-1-lamp.png'), photo('gate', 'picture-2-gate.png')],
      onMoved: change => moved.push(change.name),
    });
    await settle();
    expect(
      items()
        .entries.map(each => each.file.name)
        .sort(),
    ).toEqual(['picture-1-lamp.png', 'picture-2-gate.png']);
    expect(items().attachmentNames).toContain('picture-2-gate.png');
    expect(moved).toEqual([]);
  });

  test('the same picture added again is ONE chip: the new one is dropped and the number the first already has is reported; one added when another device already put it in the draft too', async () => {
    const told: string[] = [];
    const first = entry('a1', 'ready', view('lamp', 'picture-1-lamp.png'));
    const again = entry('a2', 'ready', view('lamp', 'picture-2-lamp.png'));
    const { removedLocally } = mountWithAlready(told, { entries: [first, again], items: [] });
    await settle();
    expect(removedLocally).toEqual(['a2']);
    expect(told).toEqual(['picture-1-lamp.png']);
    // Another device already put it in the draft as number 3: this device's copy of it is dropped and 3 is what its words need.
    const told2: string[] = [];
    const mine = entry('b1', 'ready', view('shed', 'picture-4-shed.png'));
    const other = mountWithAlready(told2, { entries: [], items: [photo('shed', 'picture-3-shed.png')] });
    await settle();
    other.world.setEntries?.([mine]);
    await settle();
    expect(other.removedLocally).toEqual(['b1']);
    expect(told2).toEqual(['picture-3-shed.png']);
  });

  test('removing a chip removes it on every device; a file removed elsewhere goes from here too', async () => {
    // Arrange — this device's file, already seen back in the draft, and another device's.
    const { world, items, changes, removedLocally, root } = mount({
      entries: [entry('l1', 'ready', view('mine'))],
      items: [photo('theirs')],
      call: async () => download('theirs'),
    });
    await settle();
    await settle();

    // Act — remove theirs here; then another device removes mine.
    const theirs = items().entries.find(each => each.localId === 'shared:theirs') as PendingAttachment;
    run(() => items().remove(theirs));
    run(() => world.setItems?.([]));
    await settle();

    // Assert
    expect(changes).toEqual([{ add: [photo('mine')] }, { remove: ['theirs'] }]);
    expect(removedLocally).toEqual(['l1']);
    run(() => root.unmount());
  });

  test("removes this device's own shared file everywhere, and an unshared one only here", async () => {
    const { items, changes, removedLocally, root } = mount({
      entries: [entry('l1', 'ready', view('mine')), entry('l2', 'failed')],
    });
    await settle();
    const [mine, failed] = items().entries as [PendingAttachment, PendingAttachment];

    run(() => items().remove(failed));
    run(() => items().remove(mine));

    expect(changes).toEqual([{ add: [photo('mine')] }, { remove: ['mine'] }]);
    expect(removedLocally).toEqual(['l2', 'l1']);
    run(() => root.unmount());
  });

  test("shows another device's uploads as placeholders nobody here can remove, and tells the others about its own", async () => {
    const { items, reported, changes, root } = mount({
      entries: [entry('l1', 'uploading')],
      uploads: [
        { device: 'Kirin’s iPhone', name: 'photo.JPG' },
        { device: 'Kirin’s iPhone', name: 'spec.pdf' },
        { device: 'Kirin’s iPhone', name: 'notes' },
        { device: 'Kirin’s iPhone', name: 'network-trace.png' },
      ],
    });
    await settle();

    // Its type is guessed from its name, which is all presence carries.
    expect(
      items()
        .entries.slice(1)
        .map(each => each.file.type),
    ).toEqual(['image/jpeg', 'application/pdf', '', 'image/png']);
    const placeholder = items().entries.at(-1) as PendingAttachment;
    expect(placeholder).toMatchObject({ status: 'uploading', note: 'uploading on Kirin’s iPhone', removable: false });
    run(() => items().remove(placeholder));
    expect(changes).toEqual([]);
    expect(reported).toEqual([['l1.png']]);
    run(() => root.unmount());
  });

  test('opens another device’s document by reading it from the daemon; this device’s own as it is', async () => {
    const shown: File[] = [];
    const { items, root } = mount({
      entries: [entry('l1', 'ready', view('mine'))],
      items: [photo('doc', 'notes.pdf', 'application/pdf')],
      call: async () => download('doc'),
    });
    await settle();
    const doc = items().entries.find(each => each.localId === 'shared:doc') as PendingAttachment;
    const mine = items().entries[0] as PendingAttachment;

    await runAsync(async () => items().open(doc, file => shown.push(file)));
    await settleUntil(() => shown.length === 1, 'the document from the daemon', runAsync);
    run(() => items().open(mine, file => shown.push(file)));

    expect(shown.map(file => [file.name, file.size])).toEqual([
      ['notes.pdf', 2],
      ['mine.png', 1],
    ]);
    run(() => root.unmount());
  });

  test('a document that cannot be read just now leaves the chip as it is', async () => {
    const shown: File[] = [];
    const { items, root } = mount({
      items: [photo('doc', 'notes.pdf', 'application/pdf'), photo('pic')],
      call: async () => {
        throw new DaemonCallError(500, 'http_500', 'The daemon answered 500.');
      },
    });
    await settle();
    const doc = items().entries.find(each => each.localId === 'shared:doc') as PendingAttachment;
    await runAsync(async () => items().open(doc, file => shown.push(file)));
    await settle();
    expect(shown).toEqual([]);
    expect(items().entries.find(each => each.localId === 'shared:pic')?.objectUrl).toBeUndefined();
    run(() => root.unmount());
  });

  test('never shares a file from the session the composer showed before a switch', async () => {
    const { world, changes, root } = mount({ entries: [entry('l1', 'ready', view('old'))] });
    await settle();

    run(() => world.setSession?.('s2'));
    await settle();
    run(() => world.setEntries?.([entry('l2', 'ready', view('new'))]));
    await settle();

    expect(changes).toEqual([{ add: [photo('old')] }, { add: [photo('new')] }]);
    run(() => root.unmount());
  });

  test('shares the place picked here, takes a place picked elsewhere, and clears it when either removes it', async () => {
    // Arrange
    const fix = { latitude: 1.29, longitude: 103.85, accuracyMeters: 12, capturedAt: 5 };
    const { world, changes, root } = mount();
    await settle();

    // Act — this device picks a place, then names it.
    run(() => world.setLocation?.({ kind: 'ready', fix }));
    await settle();
    run(() => world.setLocation?.({ kind: 'ready', fix: { ...fix, place: 'office' } }));
    await settle();

    // Assert
    const item = { kind: 'location' as const, id: SHARED_LOCATION_ID, ...fix };
    expect(changes).toEqual([
      { remove: [SHARED_LOCATION_ID], add: [item] },
      { remove: [SHARED_LOCATION_ID], add: [{ ...item, place: 'office' }] },
    ]);

    // Another device moves it; then removes it.
    run(() => world.setItems?.([{ ...item, latitude: 2, place: 'home' } as SharedDraftItem]));
    await settle();
    expect(world.location).toEqual({ kind: 'ready', fix: { ...fix, latitude: 2, place: 'home' } });
    run(() => world.setItems?.([]));
    await settle();
    expect(world.location).toBeNull();

    // Removed here: it goes everywhere.
    run(() => world.setLocation?.({ kind: 'ready', fix }));
    await settle();
    run(() => world.setLocation?.(null));
    await settle();
    expect(changes.at(-1)).toEqual({ remove: [SHARED_LOCATION_ID] });
    run(() => root.unmount());
  });

  test('forgets what it shared once the message is sent', async () => {
    const { world, items, changes, root } = mount({ entries: [entry('l1', 'ready', view('a'))] });
    await settle();
    run(() => items().sent());
    run(() => world.setEntries?.([]));
    run(() => world.setItems?.([]));
    await settle();
    run(() => world.setEntries?.([entry('l2', 'ready', view('a'))]));
    await settle();
    expect(changes).toEqual([{ add: [photo('a')] }, { add: [photo('a')] }]);
    run(() => root.unmount());
  });
});
