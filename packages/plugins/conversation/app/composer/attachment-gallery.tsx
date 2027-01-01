/**
 * The transcript's attachment strip, ported from
 * `ui/src/components/AttachmentImage.tsx`.
 *
 * Three surfaces, all of them inherited from the original unchanged:
 *
 *  - a THUMBNAIL for anything that renders as an image, which opens the shared
 *    full-screen `ImageViewer` (a real modal `<dialog>`) over all of the
 *    message's pictures;
 *  - a DOCUMENT CARD for everything else, stating the type, the size, whether
 *    text was extracted for the agent, and offering Open/Download once the
 *    bytes have actually arrived;
 *  - a GALLERY that shows `initialLimit` at rest with a "Show N more" control,
 *    because a tool group can attach a lot at once.
 *
 * Loading is lazy: nothing is fetched until the strip is within 320px of the
 * viewport, which is what keeps a long transcript from pulling every
 * attachment it ever mentioned.
 *
 * WHAT CHANGED FOR FERRETRY. The original addressed attachments by
 * `${ferretId}/${attachmentId}` against a page-global client. Attachment ids
 * are daemon-local, so two pairings can name two different files with the same
 * pair of ids, and a cache keyed on that pair would happily hand one daemon's
 * bytes to another. Every read and every cache slot here carries the daemon:
 * `DaemonAttachmentBlobCache` keys on `(daemonId, ferretId, attachmentId)` and
 * the gallery takes the connection as a prop.
 */

import { cn, ExternalLink as ExternalAnchor, type ViewerImage } from '@ferretry/app/ui';
import { Download, ExternalLink, FileText, ImageOff } from 'lucide-react';
import { createContext, type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AttachmentBlobUrlPort,
  DaemonAttachmentBlobCache,
  type DaemonAttachmentScope,
  daemonAttachmentScope,
} from './attachment-blob-cache.ts';
import { AttachmentPlusButton, AttachmentPlusNote, AttachmentWithPlus, useAttachmentPlus } from './attachment-plus.tsx';
import { loadAttachmentBlob } from './attachment-source.ts';
import { NumberPill } from './number-pill.tsx';
import { plainName } from './picture-numbers.ts';
import { useKeepDrawn } from '../features/tap-to-load/keep-drawn.ts';
import { TapToLoad } from '../features/tap-to-load/tap-to-load.tsx';
import { LazyImageViewer, prefetchImageViewer } from '../image-viewer-piece.ts';
import {
  attachmentTypeLabel,
  formatAttachmentSize,
  isBrowserOpenableAttachment,
  isImageMime,
  type StoredTranscriptAttachment,
  type TranscriptImage,
  textExtractionFailureCopy,
} from './attachments.ts';
import { useOptionalConversationClient } from '../client.ts';
import { LargeFileCard } from '../files/large-file-card.tsx';
import type { StoredFile } from '../../contract/index.ts';
import { openFileViewer } from '../files/file-viewer-store.ts';
import { sharedFileList, useStoredFileOf } from '../files/stored-file-lookup.ts';
import { storedFileOf } from '../files/stored-files.ts';
import { type ConversationCaller, type DaemonConnection, daemonFerretScope } from './seam.ts';
import {
  loadTranscriptImageBlob,
  transcriptImageCacheId,
  transcriptImageErrorMessage,
  transcriptImageHandleOf,
} from './seam-attachments.ts';

/** The browser's own object-URL pair, isolated so tests never touch it. */
const browserBlobUrls: AttachmentBlobUrlPort = {
  create: blob => URL.createObjectURL(blob),
  revoke: url => URL.revokeObjectURL(url),
};

/** The daemon read, injected so a test or the visual harness stays offline. */
type AttachmentBlobLoader = (daemon: DaemonConnection, scope: DaemonAttachmentScope) => Promise<Blob>;

interface GalleryEnvironment {
  readonly cache: DaemonAttachmentBlobCache | null;
  /**
   * The daemon read, or nothing for "read through the carrier router" — which is every production
   * mount: the half's generated client, never the network directly.
   */
  readonly load: AttachmentBlobLoader | undefined;
  readonly urls: AttachmentBlobUrlPort;
}

const AttachmentGalleryContext = createContext<GalleryEnvironment>({
  cache: null,
  load: undefined,
  urls: browserBlobUrls,
});

export interface AttachmentGalleryProviderProps {
  children: ReactNode;
  /** Overrides the daemon read; the harness and tests supply their own bytes. */
  load?: AttachmentBlobLoader;
  /** Overrides `URL.createObjectURL`, which jsdom-class DOMs do not implement. */
  urls?: AttachmentBlobUrlPort;
}

/**
 * One shared blob cache for a whole screen. Without it each attachment holds a
 * cache of one and re-fetches on every remount, which is what a virtualised
 * transcript does constantly.
 */
export const AttachmentGalleryProvider = ({
  children,
  load,
  urls = browserBlobUrls,
}: AttachmentGalleryProviderProps) => {
  const cache = useRef<DaemonAttachmentBlobCache | null>(null);
  cache.current ??= new DaemonAttachmentBlobCache(urls);
  useEffect(() => () => cache.current?.dispose(), []);
  return (
    <AttachmentGalleryContext.Provider value={{ cache: cache.current, load, urls }}>
      {children}
    </AttachmentGalleryContext.Provider>
  );
};

/**
 * The half's client when the gallery is drawn inside a Conversation surface; `null` in a suite that mounts it on its
 * own (that suite gives the provider a `load`).
 */
const useOptionalClient = (): ConversationCaller | null => useOptionalConversationClient();

/**
 * The shared cache when a provider is above us, a private one-slot cache when
 * there is not. An attachment rendered outside a provider still has to release
 * its object URL on unmount.
 */
const useAttachmentCache = (): { cache: DaemonAttachmentBlobCache; load: AttachmentBlobLoader } => {
  const environment = useContext(AttachmentGalleryContext);
  const client = useOptionalClient();
  const routed = useMemo<AttachmentBlobLoader>(
    () => (_daemon, scope) => {
      if (client === null) return Promise.reject(new Error('no daemon client to read the attachment through'));
      const handle = transcriptImageHandleOf(scope.attachmentId);
      return handle === undefined
        ? loadAttachmentBlob(client, scope, scope.attachmentId)
        : loadTranscriptImageBlob(client, scope.ferretId, handle);
    },
    [client],
  );
  const local = useRef<DaemonAttachmentBlobCache | null>(null);
  local.current ??= new DaemonAttachmentBlobCache(environment.urls, 1);
  useEffect(() => () => local.current?.dispose(), []);
  return { cache: environment.cache ?? local.current, load: environment.load ?? routed };
};

/**
 * True once the element is near what is read: measured around the chat's own box, whose soft edge cuts
 * the distance off when it is measured around the window. Outside a chat it is the window. A DOM without
 * `IntersectionObserver` (and the eager case) reports visible immediately
 * rather than never loading anything.
 */
const useNearViewport = (ref: RefObject<HTMLElement | null>, eager: boolean): boolean => {
  const [visible, setVisible] = useState(eager);
  useEffect(() => {
    if (visible || eager) return;
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: element.closest('.fy-transcript'), rootMargin: '320px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [eager, ref, visible]);
  return visible;
};

/** An attachment renders as an image when it says so, or when only its name does. */
export const isImageAttachment = (image: TranscriptImage): boolean =>
  image.kind !== 'attachment' ||
  isImageMime(image.mime) ||
  (!image.mime && /\.(?:png|jpe?g|gif|webp)$/i.test(image.filename));

/**
 * The card's Open/Download affordance, at the original's 44px touch floor.
 *
 * The original rendered one `<a>` whose `href` appeared only once the bytes
 * arrived, marked `aria-disabled` and swallowing its own click until then. A
 * link without an href is not a link — biome's `useValidAnchor` says so and
 * the build agrees — so the element swaps: a real `<a href>` once the blob URL
 * exists, a genuinely `disabled` button before that. Same classes, same dim,
 * same 44px box; the difference is that the pre-load state is now announced as
 * an unavailable control instead of as a link that quietly does nothing.
 */
const ACTION_CLASS =
  'inline-flex min-h-[44px] min-w-[44px] items-center gap-1 rounded-control px-2 text-muted hover:bg-surface hover:text-fg disabled:opacity-50';

interface AttachmentCardProps {
  daemon: DaemonConnection;
  attachment: StoredTranscriptAttachment;
}

const AttachmentDocumentCard = ({ daemon, attachment }: AttachmentCardProps) => {
  const plus = useAttachmentPlus({ daemon, attachment });
  const { cache, load } = useAttachmentCache();
  const host = useRef<HTMLDivElement | null>(null);
  const visible = useNearViewport(host, false);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useKeepDrawn(visible && !failed);

  useEffect(() => {
    if (!visible) return;
    const scope = daemonAttachmentScope(daemonFerretScope(daemon, attachment.ferretId), attachment.attachmentId);
    let active = true;
    setSrc('');
    setFailed(false);
    void cache
      .acquire(scope, () => load(daemon, scope))
      .then(url => {
        if (active) setSrc(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      cache.release(scope);
    };
  }, [attachment.attachmentId, attachment.ferretId, cache, daemon, load, visible]);

  // The person's own message often has no size in its record: the chat's list knows it.
  const listed = useStoredFileOf(attachment.ferretId, attachment.attachmentId);
  const size = attachment.size ?? (listed.state === 'ready' ? listed.file?.size : undefined);
  // The kind in words, then the size: the raw type only when nothing better is known, and never twice.
  const metadata = [attachmentTypeLabel(attachment.mime), formatAttachmentSize(size)].filter(Boolean).join(' · ');
  const client = useOptionalConversationClient();
  const [unreadable, setUnreadable] = useState(false);
  // The press waits for the chat's own list (it has the size: a message of the person's own often has none in its record). Only when
  // that cannot be read are the card's own facts used, and never with no size: an empty file would be shown.
  const openStored = async (): Promise<void> => {
    setUnreadable(false);
    const show = (file: StoredFile) => openFileViewer({ daemon: daemon.daemonId, ferret: attachment.ferretId, file });
    try {
      if (client === null) throw new Error('no client');
      const listed = (await sharedFileList(client, attachment.ferretId)).find(
        file => file.id === attachment.attachmentId,
      );
      if (listed !== undefined) return show(listed);
    } catch {
      // fall through to what the card itself knows
    }
    if (attachment.size === undefined || attachment.size <= 0) return setUnreadable(true);
    show(storedFileOf(attachment));
  };
  return (
    <div
      ref={host}
      className="flex min-w-0 max-w-full gap-2 rounded-control border border-border-soft bg-surface-2 p-2 text-left"
    >
      <FileText size={18} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-meta leading-tight">
        <span className="flex min-w-0 items-center gap-1 text-fg" title={plainName(attachment.filename)}>
          <NumberPill filename={attachment.filename} />
          <span className="truncate">{plainName(attachment.filename)}</span>
        </span>
        <span className="block truncate text-faint" title={metadata}>
          {metadata}
        </span>
        {attachment.textExtraction && (
          <span className="block text-faint">
            text extracted for agent{attachment.textExtraction.truncated ? ' · truncated' : ''}
          </span>
        )}
        {attachment.textExtractionFailure && (
          <span className="block text-warn" role="status">
            {textExtractionFailureCopy(attachment.textExtractionFailure.code)}
          </span>
        )}
        {failed ? (
          <span className="block text-warn">file could not be opened</span>
        ) : (
          <>
            {!src && (
              <span className="block text-muted" role="status">
                loading file…
              </span>
            )}
            <span className="mt-1 flex flex-wrap gap-1">
              {/* A kind the browser does not open itself (a clip, a song, a text) is shown beside the chat. */}
              {!isBrowserOpenableAttachment(attachment.mime) && (
                <button
                  type="button"
                  className={ACTION_CLASS}
                  aria-label={`Open ${attachment.filename}`}
                  onClick={() => void openStored()}
                >
                  <ExternalLink size={14} aria-hidden="true" /> Open
                </button>
              )}
              {unreadable && (
                <span className="flex flex-wrap items-center gap-1 text-warn" role="alert">
                  This file could not be read.
                  <button type="button" className={ACTION_CLASS} onClick={() => void openStored()}>
                    Try again
                  </button>
                </span>
              )}
              {isBrowserOpenableAttachment(attachment.mime) &&
                (src ? (
                  <ExternalAnchor href={src} className={ACTION_CLASS} aria-label={`Open ${attachment.filename}`}>
                    <ExternalLink size={14} aria-hidden="true" /> Open
                  </ExternalAnchor>
                ) : (
                  <button type="button" disabled className={ACTION_CLASS} aria-label={`Open ${attachment.filename}`}>
                    <ExternalLink size={14} aria-hidden="true" /> Open
                  </button>
                ))}
              {src ? (
                <a
                  href={src}
                  download={attachment.filename}
                  className={ACTION_CLASS}
                  aria-label={`Download ${attachment.filename}`}
                >
                  <Download size={14} aria-hidden="true" /> Download
                </a>
              ) : (
                <button type="button" disabled className={ACTION_CLASS} aria-label={`Download ${attachment.filename}`}>
                  <Download size={14} aria-hidden="true" /> Download
                </button>
              )}
            </span>
          </>
        )}
        <AttachmentPlusNote note={plus.note} />
      </div>
      <AttachmentPlusButton add={plus.add} filename={attachment.filename} />
    </div>
  );
};

/** The bytes of one stored image as an object URL, refused unless they really are an image. */
const acquireImage = (
  cache: DaemonAttachmentBlobCache,
  load: AttachmentBlobLoader,
  daemon: DaemonConnection,
  scope: DaemonAttachmentScope,
): Promise<string> =>
  cache.acquire(scope, async () => {
    const blob = await load(daemon, scope);
    if (!isImageMime(blob.type)) throw new Error('attachment response was not an image');
    return blob;
  });

/**
 * The cache slot of a stored or transcript image; an inline one carries its own bytes and has none.
 * A transcript image's slot is named by its handle behind a prefix no stored attachment id can wear, and
 * like every slot it carries the daemon and the ferret.
 */
const imageScope = (
  daemon: DaemonConnection,
  image: Exclude<TranscriptImage, { readonly kind: 'inline' }>,
): DaemonAttachmentScope =>
  image.kind === 'attachment'
    ? daemonAttachmentScope(daemonFerretScope(daemon, image.ferretId), image.attachmentId)
    : daemonAttachmentScope(daemonFerretScope(daemon, image.ferretId), transcriptImageCacheId(image.handle));

/** The placeholder a transcript image holds its place with: no size is known until the bytes arrive. */
const TRANSCRIPT_PLACEHOLDER = 'aspect-[16/10] w-[min(100%,320px)]';

interface AttachmentThumbnailProps {
  daemon: DaemonConnection;
  image: TranscriptImage;
  onOpen: () => void;
}

const AttachmentThumbnail = ({ daemon, image, onOpen }: AttachmentThumbnailProps) => {
  const { cache, load } = useAttachmentCache();
  const host = useRef<HTMLDivElement | null>(null);
  const visible = useNearViewport(host, image.kind === 'inline');
  // A picture is on this row: the viewer it opens in is fetched now, so a tap shows no wait.
  useEffect(prefetchImageViewer, []);
  const [src, setSrc] = useState(image.kind === 'inline' ? image.src : '');
  /** Why the picture is not there, or null while it is. Empty for a kind that states no reason. */
  const [failed, setFailed] = useState<string | null>(null);
  useKeepDrawn(visible && failed === null);

  // The effect is keyed on WHAT the image is, never on the object that describes it: a parent that
  // rebuilds its attachment objects on every render (the hand-off message does) would otherwise reset
  // `src` and refetch on each of them, and the picture would sit on its skeleton for good.
  const daemonRef = useRef(daemon);
  daemonRef.current = daemon;
  const imageRef = useRef(image);
  imageRef.current = image;
  const inlineSrc = image.kind === 'inline' ? image.src : '';
  const ferretId = image.kind === 'inline' ? '' : image.ferretId;
  const attachmentId =
    image.kind === 'attachment' ? image.attachmentId : image.kind === 'transcript' ? image.handle : '';
  const kind = image.kind;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `kind`, `ferretId`, `attachmentId` and `inlineSrc` ARE the image's identity; the refs carry the rest.
  useEffect(() => {
    setFailed(null);
    const current = imageRef.current;
    if (current.kind === 'inline') {
      setSrc(inlineSrc);
      return;
    }
    setSrc('');
    if (!visible) return;
    const scope = imageScope(daemonRef.current, current);
    let active = true;
    void acquireImage(cache, load, daemonRef.current, scope)
      .then(url => {
        if (active) setSrc(url);
      })
      .catch((error: unknown) => {
        if (active) setFailed(imageRef.current.kind === 'transcript' ? transcriptImageErrorMessage(error) : '');
      });
    return () => {
      active = false;
      cache.release(scope);
    };
  }, [cache, daemon.daemonId, inlineSrc, kind, load, ferretId, attachmentId, visible]);

  const filename = image.kind === 'attachment' ? image.filename : image.alt;
  const alt = image.kind === 'attachment' ? (image.alt ?? image.filename) : image.alt;
  const size = image.kind === 'attachment' ? formatAttachmentSize(image.size) : '';
  const transcript = image.kind === 'transcript';

  return (
    <div ref={host} className="min-w-0 max-w-full" data-transcript-image={transcript ? 'present' : undefined}>
      {failed !== null && transcript ? (
        <div
          className="flex min-h-[44px] max-w-full items-center gap-2 rounded-control border border-border-soft bg-surface-2 px-3 py-2 text-left text-meta text-muted"
          data-transcript-image-state="failed"
        >
          <ImageOff size={18} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0">Image unavailable — {failed}</span>
        </div>
      ) : failed !== null ? (
        <div className="flex min-h-[72px] min-w-[160px] items-center gap-2 rounded-control border border-border-soft bg-surface-2 px-3 py-2 text-left text-meta text-muted">
          <ImageOff size={18} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate text-fg-soft">{filename}</span>
            {size && <span className="block text-faint">{size}</span>}
            <span className="block text-warn">no longer available</span>
          </span>
        </div>
      ) : src ? (
        <AttachmentWithPlus daemon={daemon} attachment={image.kind === 'attachment' ? image : undefined}>
          <button
            type="button"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center max-w-full overflow-hidden rounded-control border border-border-soft bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={onOpen}
            aria-label={`Expand ${alt}`}
            data-transcript-image-state={transcript ? 'loaded' : undefined}
          >
            <img
              src={src}
              alt={alt}
              loading="lazy"
              className={cn('max-w-full object-contain', transcript ? 'max-h-[360px]' : 'max-h-[280px]')}
              onError={() => setFailed(transcript ? transcriptImageErrorMessage(undefined) : '')}
            />
          </button>
        </AttachmentWithPlus>
      ) : (
        <div
          className={cn(
            'animate-pulse rounded-control border border-border-soft bg-surface-2 motion-reduce:animate-none',
            transcript ? TRANSCRIPT_PLACEHOLDER : 'min-h-[72px] min-w-[160px]',
          )}
          role="status"
          aria-label={`Loading ${alt}`}
          data-transcript-image-state={transcript ? 'loading' : undefined}
        />
      )}
    </div>
  );
};

interface GalleryViewerProps {
  daemon: DaemonConnection;
  /** Every viewable picture of the message, in order, with the stable key the gallery gave it. */
  entries: readonly { readonly key: string; readonly image: TranscriptImage }[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

/**
 * The viewer over a message's pictures. It asks the shared cache for the picture on screen and its two
 * neighbours — the same slots the thumbnails already hold, so an opened picture costs no request and a
 * swipe lands on one that is already there.
 */
const GalleryViewer = ({ daemon, entries, index, onIndexChange, onClose }: GalleryViewerProps) => {
  const { cache, load } = useAttachmentCache();
  const [resolved, setResolved] = useState<ReadonlyMap<string, string | null>>(new Map());
  const daemonRef = useRef(daemon);
  daemonRef.current = daemon;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const wanted = [index - 1, index, index + 1].filter(at => at >= 0 && at < entries.length);
  const wantedKeys = wanted.map(at => entries[at]?.key ?? '').join('|');

  // biome-ignore lint/correctness/useExhaustiveDependencies: `wantedKeys` encodes the window; the refs carry the entries.
  useEffect(() => {
    let active = true;
    const held: DaemonAttachmentScope[] = [];
    for (const at of wanted) {
      const entry = entriesRef.current[at];
      if (!entry) continue;
      if (entry.image.kind === 'inline') {
        const inline = entry.image.src;
        setResolved(previous =>
          previous.get(entry.key) === inline ? previous : new Map(previous).set(entry.key, inline),
        );
        continue;
      }
      const scope = imageScope(daemonRef.current, entry.image);
      held.push(scope);
      void acquireImage(cache, load, daemonRef.current, scope)
        .then(url => {
          if (active) setResolved(previous => new Map(previous).set(entry.key, url));
        })
        .catch(() => {
          if (active) setResolved(previous => new Map(previous).set(entry.key, null));
        });
    }
    return () => {
      active = false;
      for (const scope of held) cache.release(scope);
    };
  }, [cache, daemon.daemonId, load, wantedKeys]);

  const images = entries.map<ViewerImage>(({ key, image }) => {
    const src = resolved.get(key);
    const attachment = image.kind === 'attachment';
    return {
      key,
      src: src ?? null,
      failed: src === null,
      alt: attachment ? (image.alt ?? image.filename) : image.alt,
      filename: attachment ? image.filename : image.alt,
      ...(attachment && image.size !== undefined ? { meta: formatAttachmentSize(image.size) } : {}),
    };
  });
  return <LazyImageViewer images={images} index={index} onClose={onClose} onIndexChange={onIndexChange} />;
};

export interface TranscriptAttachmentGalleryProps {
  /** The pairing that owns every attachment in `images`. */
  daemon: DaemonConnection;
  images: readonly TranscriptImage[];
  /** Tool groups show four at rest; user messages omit this and show all. */
  initialLimit?: number;
  className?: string;
}

/**
 * Stable React keys for a list that may legitimately repeat an attachment.
 *
 * The original disambiguated duplicates with the array index, which makes the
 * key change whenever the list is reordered or an earlier entry is removed —
 * remounting an already-loaded image. Numbering repeats of the same identity
 * instead keeps every key tied to what the entry IS.
 */
const galleryKeys = (images: readonly TranscriptImage[]): string[] => {
  const seen = new Map<string, number>();
  return images.map(image => {
    const identity =
      image.kind === 'attachment'
        ? `${image.ferretId}/${image.attachmentId}`
        : image.kind === 'transcript'
          ? `${image.ferretId}/${transcriptImageCacheId(image.handle)}`
          : `inline/${image.alt}/${image.src.length}`;
    const repeat = seen.get(identity) ?? 0;
    seen.set(identity, repeat + 1);
    return repeat === 0 ? identity : `${identity}#${repeat}`;
  });
};

/** A stored file that is large (above 32 MiB) is drawn as its own card and loads nothing; any other is drawn as it always was. */
const LargeOrSmall = ({
  daemon,
  attachment,
  children,
}: {
  daemon: DaemonConnection;
  attachment: StoredTranscriptAttachment;
  children: ReactNode;
}) => {
  const found = useStoredFileOf(attachment.ferretId, attachment.attachmentId);
  // While the list is not read the card is drawn as today (one small 404 for a large file does no harm); a picture never waits for it.
  if (found.state === 'ready' && found.file?.large === true)
    return <LargeFileCard attachment={attachment} daemon={daemon} file={found.file} />;
  return <>{children}</>;
};

export const TranscriptAttachmentGallery = ({
  daemon,
  images,
  initialLimit,
  className,
}: TranscriptAttachmentGalleryProps) => {
  const [showAll, setShowAll] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (images.length === 0) return null;
  const visible = initialLimit && !showAll ? images.slice(0, initialLimit) : images;
  const hidden = images.length - visible.length;
  // Keys are numbered over the WHOLE list, so a picture keeps its key whichever prefix is on screen.
  const allKeys = galleryKeys(images);
  const keys = allKeys.slice(0, visible.length);
  const viewable = images.flatMap((image, at) =>
    image.kind === 'attachment' && !isImageAttachment(image) ? [] : [{ key: allKeys[at] ?? '', image }],
  );
  const openAt = openKey === null ? -1 : viewable.findIndex(entry => entry.key === openKey);
  return (
    <>
      <div className={cn('min-w-0 space-y-1.5', className)}>
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          {/* Each its own: when the link turns slow, one that is drawn stays and one far down the message waits for a tap. */}
          {visible.map((image, index) => {
            const drawn = (
              <TapToLoad
                key={keys[index]}
                what={isImageAttachment(image) ? 'image' : 'attachment'}
                {...(image.kind === 'attachment' ? { bytes: image.size } : {})}
              >
                {image.kind === 'attachment' && !isImageAttachment(image) ? (
                  <AttachmentDocumentCard daemon={daemon} attachment={image} />
                ) : (
                  <AttachmentThumbnail daemon={daemon} image={image} onOpen={() => setOpenKey(keys[index] ?? null)} />
                )}
              </TapToLoad>
            );
            // A stored file may be a large one: only the list of the chat's files knows, and the old route has no such file.
            return image.kind === 'attachment' ? (
              <LargeOrSmall attachment={image} daemon={daemon} key={keys[index]}>
                {drawn}
              </LargeOrSmall>
            ) : (
              drawn
            );
          })}
        </div>
        {hidden > 0 && (
          <button
            type="button"
            className="inline-flex min-h-[44px] items-center rounded-control px-2 text-meta text-muted hover:bg-surface-2 hover:text-fg"
            onClick={() => setShowAll(true)}
          >
            Show {hidden} more attachment{hidden === 1 ? '' : 's'}
          </button>
        )}
      </div>
      {/* Outside the spaced column: a margin rule on its children would otherwise nudge the top-layer dialog. */}
      {openAt >= 0 && (
        <GalleryViewer
          daemon={daemon}
          entries={viewable}
          index={openAt}
          onClose={() => setOpenKey(null)}
          onIndexChange={next => setOpenKey(viewable[next]?.key ?? null)}
        />
      )}
    </>
  );
};
