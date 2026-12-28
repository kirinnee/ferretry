/**
 * THE COMPOSER'S FILES AND PLACE, SHARED WITH THE OWNER'S OTHER DEVICES (&F331 phase 3).
 *
 * The ＋, a drop and a paste still go through ONE flow, `useComposerAttachments`: the file is uploaded
 * from the device it was picked on, exactly as before. What this adds is everything after that:
 *
 * - a file that finished uploading joins the shared draft, so every other device shows its chip;
 * - a chip removed on any device goes from every device;
 * - files another device attached show here too, named by the draft and drawn from the daemon's own
 *   copy, and a send from here names them like any other;
 * - a file still uploading on another device shows here as a placeholder ("uploading on <device>");
 * - the shared place (location) is one item, kept the same way.
 *
 * A file waiting offline for the outbox stays this device's own until it is uploaded: nobody else can
 * fetch bytes that have not reached the daemon.
 */
import type { LocationDraft, LocationFix } from '@ferretry/app';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DraftItem } from '../../contract/index.ts';
import type { SharedDraft } from './use-shared-draft.ts';
import { loadAttachmentBlob } from './attachment-source.ts';
import { isImageMime } from './attachments.ts';
import type { PendingAttachment } from './pending-attachments.tsx';
import { nextFreeNumber, numberOfName, plainName } from './picture-numbers.ts';
import type { ConversationCaller, DaemonFerretScope } from './seam.ts';

type SharedDraftAttachment = Extract<DraftItem, { readonly kind: 'attachment' }>;
type SharedDraftLocation = Extract<DraftItem, { readonly kind: 'location' }>;
type SharedDraftItem = DraftItem;

/** The one place a draft carries. */
export const SHARED_LOCATION_ID = 'location';

const REMOTE_PREFIX = 'shared:';
const UPLOADING_PREFIX = 'uploading:';

const isAttachment = (item: SharedDraftItem): item is SharedDraftAttachment => item.kind === 'attachment';

/** Presence names a file another device is uploading, not its type; its name is the best guess there is. */
const typeFromName = (name: string): string => {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension === 'png' || extension === 'gif' || extension === 'webp') return `image/${extension}`;
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'pdf') return 'application/pdf';
  return '';
};

const attachmentItem = (entry: PendingAttachment): SharedDraftAttachment | undefined =>
  entry.status === 'ready' && entry.view !== undefined
    ? {
        kind: 'attachment',
        id: entry.view.id,
        // The name the box shows (its number): another device draws the same chip, not the store's first name of the content.
        name: entry.file.name,
        mime: entry.view.mime,
        bytes: entry.view.size,
      }
    : undefined;

const locationItem = (fix: LocationFix): SharedDraftLocation => ({
  kind: 'location',
  id: SHARED_LOCATION_ID,
  latitude: fix.latitude,
  longitude: fix.longitude,
  accuracyMeters: fix.accuracyMeters,
  capturedAt: fix.capturedAt,
  ...(fix.place === undefined ? {} : { place: fix.place }),
});

const fixOf = (item: SharedDraftLocation): LocationFix => ({
  latitude: item.latitude,
  longitude: item.longitude,
  accuracyMeters: item.accuracyMeters,
  capturedAt: item.capturedAt,
  ...(item.place === undefined ? {} : { place: item.place }),
});

const sameFix = (a: LocationFix | null, b: LocationFix | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.accuracyMeters === b.accuracyMeters &&
    a.capturedAt === b.capturedAt &&
    a.place === b.place);

/** The few pieces of the attachment flow this needs. */
interface ComposerAttachmentsView {
  readonly entries: readonly PendingAttachment[];
  readonly readyIds: readonly string[];
  readonly remove: (entry: PendingAttachment) => void;
}

/** Object URLs a browser makes; injected so a test can count them. */
interface PreviewUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

const browserUrls: PreviewUrls = {
  create: blob => URL.createObjectURL(blob),
  revoke: url => URL.revokeObjectURL(url),
};

export interface UseSharedComposerItemsInput {
  readonly client: ConversationCaller;
  readonly scope: DaemonFerretScope;
  readonly shared: SharedDraft;
  readonly attachments: ComposerAttachmentsView;
  readonly location: LocationDraft | null;
  readonly setLocation: (location: LocationDraft | null) => void;
  readonly urls?: PreviewUrls;
  /**
   * A picture that is already in this message was added again: ONE picture has ONE chip and ONE number in a message, on every device, so the
   * new one is dropped and this is told with the name the chip already has (its number is what the words need).
   */
  readonly onAlready?: (existingName: string) => void;
  /** One of this device's files was given another number because another file of the draft held its number first (the words it was written in are not changed). */
  readonly onMoved?: (moved: { readonly name: string; readonly from: number; readonly to: number }) => void;
}

export interface SharedComposerItems {
  /** Every chip to draw: this device's files, then the others' files, then their uploads in progress. */
  readonly entries: readonly PendingAttachment[];
  /** Every file a send names, from every device, in the order they were attached. */
  readonly attachmentIds: readonly string[];
  /** The name each of `attachmentIds` goes by in this message (same order), only when one differs from the name the store gave back; else `undefined`. */
  readonly attachmentNames: readonly string[] | undefined;
  /** Removes a chip here and on every device. */
  readonly remove: (entry: PendingAttachment) => void;
  /** Opens a chip's file; another device's is read from the daemon first. */
  readonly open: (entry: PendingAttachment, show: (file: File) => void) => void;
  /** The message has gone: forget what was shared from here. */
  readonly sent: () => void;
}

/** Pictures another device attached, drawn from the daemon's copy. Revoked when the chip goes. */
function useRemotePreviews(
  client: ConversationCaller,
  scope: DaemonFerretScope,
  items: readonly SharedDraftAttachment[],
  urls: PreviewUrls,
): ReadonlyMap<string, string> {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(new Map());
  const loading = useRef(new Set<string>());
  const live = useRef(previews);
  live.current = previews;
  const wanted = items.filter(item => isImageMime(item.mime)).map(item => item.id);
  /** What is wanted NOW: a load that lands after its chip went is thrown away, not shown. */
  const wantedNow = useRef(new Set(wanted));
  wantedNow.current = new Set(wanted);
  const mounted = useRef(true);
  const urlsNow = useRef(urls);
  urlsNow.current = urls;
  const key = wanted.join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `wanted`, which is new every render
  useEffect(() => {
    for (const [id, url] of live.current)
      if (!wantedNow.current.has(id)) {
        urls.revoke(url);
        setPreviews(map => {
          const next = new Map(map);
          next.delete(id);
          return next;
        });
      }
    for (const id of wantedNow.current) {
      if (live.current.has(id) || loading.current.has(id)) continue;
      loading.current.add(id);
      void loadAttachmentBlob(client, scope, id)
        .then(blob => {
          if (!mounted.current || !wantedNow.current.has(id)) return;
          const url = urls.create(blob);
          setPreviews(map => new Map(map).set(id, url));
        })
        .catch(() => {
          // No preview: the chip still names the file, and opening it tries again.
        })
        .finally(() => loading.current.delete(id));
    }
  }, [client, key, scope, urls]);
  // Everything goes with the composer — and only then: a caller handing in new `urls` is not leaving.
  useEffect(
    () => () => {
      mounted.current = false;
      for (const url of live.current.values()) urlsNow.current.revoke(url);
    },
    [],
  );
  return previews;
}

export function useSharedComposerItems({
  client,
  scope,
  shared,
  attachments,
  location,
  setLocation,
  urls = browserUrls,
  onAlready,
  onMoved,
}: UseSharedComposerItemsInput): SharedComposerItems {
  const { changeItems, items, reportUploading, uploads } = shared;
  // The chips as every device shows them now (numbers settled), for the name an added-again picture already has.
  const shownNow = useRef<readonly PendingAttachment[]>([]);
  const claimed = useRef(new Map<string, string>());
  // The files this device already held when the chat was opened: they are its own (the draft shows them back), never "added again".
  const kept = useRef<Set<string> | null>(null);
  /**
   * This device's files that joined the draft, and whether the draft has shown them back yet. Only one
   * that was seen and then went missing was removed elsewhere — one not seen yet is still on its way.
   */
  const shared_ = useRef(new Map<string, boolean>());
  const syncedFix = useRef<LocationFix | null>(null);
  /**
   * Files uploaded to the ferret the composer showed BEFORE a switch. The attachment flow forgets them
   * in the same commit, but its state still lists them for this one pass — and sharing one would put a
   * file from one ferret into another ferret's draft.
   */
  const before = useRef(new Set<string>());
  const entriesNow = useRef(attachments.entries);
  entriesNow.current = attachments.entries;
  const scopeKey = `${scope.daemonId}\n${scope.ferretId}\n${scope.item ?? ''}`;
  const firstScope = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the scope is the reset trigger, not an input
  useEffect(() => {
    shared_.current = new Map();
    claimed.current = new Map();
    kept.current = null;
    syncedFix.current = null;
    if (firstScope.current) {
      firstScope.current = false;
      return;
    }
    before.current = new Set(entriesNow.current.flatMap(entry => (entry.view === undefined ? [] : [entry.view.id])));
  }, [scopeKey]);

  // This device's finished uploads join the draft; one removed on another device goes from here too.
  useEffect(() => {
    const shown = new Set(items.map(item => item.id));
    const add: SharedDraftAttachment[] = [];
    kept.current ??= new Set(attachments.entries.map(entry => entry.localId));
    for (const entry of attachments.entries) {
      const item = attachmentItem(entry);
      if (item === undefined || before.current.has(item.id)) continue;
      const seen = shared_.current.get(item.id);
      // The same picture again: a chip of this content stands already (an earlier one here, or one another device put in the draft).
      const first = claimed.current.get(item.id);
      // A file this device held when the chat was opened is its own even when the draft shows it already.
      const heldBefore =
        first !== undefined
          ? first !== entry.localId && attachments.entries.some(other => other.localId === first)
          : seen === undefined && shown.has(item.id) && !kept.current.has(entry.localId);
      if (heldBefore) {
        const there = shownNow.current.find(
          each =>
            each.localId !== entry.localId &&
            (each.view?.id === item.id || each.localId === `${REMOTE_PREFIX}${item.id}`),
        );
        attachments.remove(entry);
        onAlready?.(
          there?.file.name ?? items.filter(isAttachment).find(each => each.id === item.id)?.name ?? entry.file.name,
        );
        continue;
      }
      if (first === undefined || !attachments.entries.some(other => other.localId === first))
        claimed.current.set(item.id, entry.localId);
      if (seen === undefined) {
        shared_.current.set(item.id, false);
        add.push(item);
      } else if (shown.has(item.id)) shared_.current.set(item.id, true);
      else if (seen) {
        shared_.current.delete(item.id);
        attachments.remove(entry);
      }
    }
    if (add.length > 0) changeItems({ add });
  }, [attachments, changeItems, items, onAlready]);

  // Two devices adding at the same moment may both give their file number 1. The order of the files in the shared draft is the same on every
  // device: the first keeps its number, and the device that owns a LATER file with a number already used gives it the next free one, once, in
  // its own chip and in the shared draft. Every other device only draws what the draft says.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read when the draft or the files change
  useEffect(() => {
    const held = items.filter(isAttachment);
    const used = new Set<number>();
    const highest = Math.max(0, ...held.flatMap(item => numberOfName(item.name)?.number ?? []));
    let next = highest;
    for (const item of held) {
      const mine = attachments.entries.find(each => each.view?.id === item.id && each.status === 'ready');
      // The draft's name is the name; a name this device settled stands until the draft shows it.
      const settled = mine === undefined ? undefined : settledNames.current.get(mine.localId);
      if (settled !== undefined && settled === item.name)
        settledNames.current.delete((mine as PendingAttachment).localId);
      const name = settled ?? item.name;
      const number = numberOfName(name);
      if (number === undefined) continue;
      if (!used.has(number.number)) {
        used.add(number.number);
        continue;
      }
      if (mine === undefined) continue;
      next = nextFreeNumber(next, used);
      const renamed = `${number.kind.toLowerCase()}-${next}-${plainName(name)}`;
      used.add(next);
      settledNames.current.set(mine.localId, renamed);
      changeItems({ remove: [item.id], add: [{ ...item, name: renamed }] });
      setSettledVersion(version => version + 1);
      onMoved?.({ name: plainName(name), from: number.number, to: next });
    }
  }, [attachments.entries, items, onMoved]);

  // The others see what this device is still uploading.
  const uploadingNames = attachments.entries
    .filter(entry => entry.status === 'uploading')
    .map(entry => entry.file.name);
  const uploadingKey = uploadingNames.join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `uploadingKey` stands for the names
  useEffect(() => {
    reportUploading(uploadingNames);
  }, [reportUploading, uploadingKey]);

  // The place: a change here is sent; a change elsewhere is taken.
  const sharedLocation = items.find((item): item is SharedDraftLocation => item.kind === 'location');
  useEffect(() => {
    const mine = location?.kind === 'ready' ? location.fix : null;
    const theirs = sharedLocation === undefined ? null : fixOf(sharedLocation);
    if (mine !== syncedFix.current) {
      syncedFix.current = mine;
      if (mine === null) changeItems({ remove: [SHARED_LOCATION_ID] });
      else if (!sameFix(mine, theirs)) changeItems({ remove: [SHARED_LOCATION_ID], add: [locationItem(mine)] });
      return;
    }
    if (sameFix(mine, theirs)) return;
    syncedFix.current = theirs;
    setLocation(theirs === null ? null : { kind: 'ready', fix: theirs });
  }, [changeItems, location, setLocation, sharedLocation]);

  const localIds = useMemo(
    () => new Set(attachments.entries.flatMap(entry => (entry.view === undefined ? [] : [entry.view.id]))),
    [attachments.entries],
  );
  const remoteItems = useMemo(
    () => items.filter(isAttachment).filter(item => !localIds.has(item.id)),
    [items, localIds],
  );
  const previews = useRemotePreviews(client, scope, remoteItems, urls);

  // Names this device settled (localId -> name) and a counter that redraws the chips when one is written.
  const settledNames = useRef(new Map<string, string>());
  const [settledVersion, setSettledVersion] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `settledVersion` redraws the chips when this device writes a settled name
  const entries = useMemo((): readonly PendingAttachment[] => {
    const remote = remoteItems.map((item): PendingAttachment => {
      const objectUrl = previews.get(item.id);
      return {
        localId: `${REMOTE_PREFIX}${item.id}`,
        file: new File([], item.name, { type: item.mime }),
        size: item.bytes,
        status: 'ready',
        ...(objectUrl === undefined ? {} : { objectUrl }),
      };
    });
    const placeholders = uploads.map(
      (upload, index): PendingAttachment => ({
        localId: `${UPLOADING_PREFIX}${index}:${upload.device}:${upload.name}`,
        file: new File([], upload.name, { type: typeFromName(upload.name) }),
        status: 'uploading',
        note: `uploading on ${upload.device}`,
        removable: false,
      }),
    );
    // A file of this device whose number another file of the draft held first was given the next free one, ONCE, by this device (it wrote
    // the new name into its own chip and into the shared draft): the chip shows that name from then on, whatever is taken out later.
    const mineNow = attachments.entries.map(entry => {
      // The name the shared draft holds for this file is its name (the shelf of this device may still say an older number); a name this
      // device settled stands until the draft shows it.
      const named =
        settledNames.current.get(entry.localId) ??
        items.filter(isAttachment).find(item => item.id === entry.view?.id)?.name;
      return named === undefined || named === entry.file.name
        ? entry
        : { ...entry, file: new File([entry.file], named, { type: entry.file.type }) };
    });
    return [...mineNow, ...remote, ...placeholders];
  }, [attachments.entries, items, previews, remoteItems, settledVersion, uploads]);

  // Every file a send names, as (file, name) PAIRS in the order of the chips: the same picture under two numbers is two files, the same pair once.
  const sendRefs = useMemo(() => {
    const seen = new Set<string>();
    return entries.flatMap(entry => {
      if (entry.status !== 'ready') return [];
      const id = entry.localId.startsWith(REMOTE_PREFIX) ? entry.localId.slice(REMOTE_PREFIX.length) : entry.view?.id;
      if (id === undefined) return [];
      const key = `${id}\0${entry.file.name}`;
      if (seen.has(key)) return [];
      seen.add(key);
      // The store's own name for it, when this device knows it; another device's chip does not say, so a numbered name is sent.
      const differs =
        entry.view === undefined
          ? numberOfName(entry.file.name) !== undefined
          : entry.view.filename !== entry.file.name;
      return [{ id, name: entry.file.name, differs }];
    });
  }, [entries]);
  shownNow.current = entries;
  const attachmentIds = useMemo(() => sendRefs.map(ref => ref.id), [sendRefs]);
  const attachmentNames = useMemo(
    () => (sendRefs.some(ref => ref.differs) ? sendRefs.map(ref => ref.name) : undefined),
    [sendRefs],
  );

  const remove = useCallback(
    (entry: PendingAttachment): void => {
      if (entry.localId.startsWith(UPLOADING_PREFIX)) return;
      if (entry.localId.startsWith(REMOTE_PREFIX)) {
        changeItems({ remove: [entry.localId.slice(REMOTE_PREFIX.length)] });
        return;
      }
      const id = entry.view?.id;
      if (id !== undefined && shared_.current.has(id)) {
        shared_.current.delete(id);
        changeItems({ remove: [id] });
      }
      attachments.remove(entry);
    },
    [attachments, changeItems],
  );

  const open = useCallback(
    (entry: PendingAttachment, show: (file: File) => void): void => {
      if (!entry.localId.startsWith(REMOTE_PREFIX)) {
        show(entry.file);
        return;
      }
      void loadAttachmentBlob(client, scope, entry.localId.slice(REMOTE_PREFIX.length))
        .then(blob => show(new File([blob], entry.file.name, { type: entry.file.type })))
        .catch(() => {
          // It could not be read just now; the chip stays, and a second tap tries again.
        });
    },
    [client, scope],
  );

  const sent = useCallback((): void => {
    shared_.current = new Map();
    claimed.current = new Map();
    kept.current = null;
    syncedFix.current = null;
  }, []);

  return { entries, attachmentIds, attachmentNames, remove, open, sent };
}
