import { createHash } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import {
  type QueueSegmentHeader,
  QueueSegmentHeaderSchema,
  type SegmentMessage,
} from '@ferretry/core-mailbox/contract';
import {
  QUEUE_BLOB_STATE,
  QUEUE_CARRY_STATE,
  QUEUE_SHARD_STATE,
  QUEUE_STATE,
  type QueueBlobRef,
  QueueBlobRefSchema,
} from '../../../contract/index.ts';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { SessionId } from '../../seams/ferret-id.ts';
import {
  type HeldMessage,
  UNROTATED_SEGMENT,
  type QueueEvent,
  QueueEventSchema,
  SegmentFold,
} from '@ferretry/core-mailbox/contract';
import type { SessionQueueStore } from '@ferretry/core-mailbox/contract';
import {
  mergeByOrder,
  ROTATE_EVENTS,
  rotationOf,
  SealedShards,
  shardName,
  shardThrough,
} from '@ferretry/core-mailbox/contract';

/** What the store tells whoever runs it when a rotation could not be written: once, until one succeeds again. */
export interface RotationFailure {
  readonly ferret: string;
  readonly error: unknown;
  /** Events in the live segment, which grows until a rotation succeeds. */
  readonly events: number;
  /** Bytes of the live file, when it could be measured. */
  readonly bytes: number | undefined;
}

/** A message whose JSON text is over this is a file of its own, not part of a queue record (the record cap is 1 MiB). */
export const BLOB_THRESHOLD_BYTES = 1024 * 1024;
/** The most text one queued message may hold: a bigger one is refused loudly rather than read whole on the main thread. */
const MAX_BLOB_BYTES = 32 * 1024 * 1024;
/** What stays in the queue line, the carry file and a sealed shard of a big message's text. */
const PREVIEW_CHARS = 80;

/** The states in which a message may still be typed, and so still needs its text. */
const needsText = (state: QueuedMessage['state']): boolean => state === 'queued' || state === 'typing';

/** The words that stand for a big text in the queue: its first characters, never a cut surrogate pair. */
function previewOf(text: string): string {
  const cut = text.slice(0, PREVIEW_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  return `${last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut}…`;
}

/** Whether a text is too big for a record: judged as the line will hold it (JSON escapes), not as raw bytes. */
function isBig(text: string): boolean {
  return text.length > 100_000 && Buffer.byteLength(JSON.stringify(text), 'utf8') - 2 > BLOB_THRESHOLD_BYTES;
}

/** A blob's id: fixed by the message and the revision of its text, so a replayed write lands on the same file. */
function blobId(messageId: string, revision: number): string {
  return `${createHash('sha256').update(messageId, 'utf8').digest('hex').slice(0, 20)}-${revision}`;
}

/** An open message with a carried blob reference, as a carry file holds it. */
type Carried = SegmentMessage & { readonly blob?: QueueBlobRef | undefined };

/** What the store keeps of one ferret between calls: the live file as it was last read or written, and the shards. */
interface Held {
  /** The live file's `version()` etag when `fold` was current; `undefined` for a file that is not there. */
  etag: string | undefined;
  readonly fold: SegmentFold;
  readonly sealed: SealedShards;
  /** The blob of each open message whose text is a file, by message id. */
  readonly blobs: Map<string, QueueBlobRef>;
  /** The answer for this fold and these shards (big texts as their previews); dropped when an event is applied. */
  answer: readonly QueuedMessage[] | undefined;
}

/**
 * A ferret's queue as a ROTATED log: a short live segment in its own state file (`state/conversation/<ferret>/queue.jsonl`)
 * and the messages that have left the queue sealed in immutable shards (`queue-shards/<ferret>~<through>.json`). See
 * {@link ROTATE_EVENTS} for why and `lib/rotation.ts` for what a rotation decides.
 *
 * DURABLE BEFORE IT ANSWERS: the state port's append is on disk when it resolves, because "accepted" is a promise
 * the message survives a daemon that goes down a moment later.
 *
 * PARSED AT THE BOUNDARY: a line that is not an event this daemon knows is skipped, so one odd line cannot hide every
 * message after it. The fold decides what each surviving event may change.
 *
 * READ ONCE, NOT EVERY LOOK. The live segment is kept folded and checked against the file's `version()` (one `lstat`):
 * unchanged, nothing is read; changed by somebody else, it is parsed again (at most {@link ROTATE_EVENTS} lines); and an
 * append this store made applies to the fold it kept instead of parsing the file again. A sealed shard never changes,
 * so each is parsed once and kept by name.
 *
 * ROTATION. Once the live segment holds `rotateEvents`, the messages that have left the queue for good are written to a
 * shard and the ones still open to a carry file (`queue-carry/<ferret>~<base>.json`), both atomically (a); then the live
 * file is replaced with a header alone (b). Nothing a rotation writes is a record of a capped file, so no message however
 * long can stop one. A crash between (a) and (b) leaves the old segment whole and authoritative — a reader uses only
 * shards at or before the live segment's `base` and only the carry file of that `base` — and the next rotation replaces them.
 * A rotation that cannot be written (the disk) is reported once and tried again at the next append.
 *
 * ONE WRITER PER FERRET AT A TIME. Every append runs inside the ferret's queue lock (`SessionQueueStore`), which is what
 * lets a rotation read the live segment and replace it without an append in between, and lets an append trust the fold it kept.
 */
export class StateQueueStore implements SessionQueueStore {
  private readonly held = new Map<string, Held>();
  /** Every shard parsed so far, by name: a shard is immutable, so it is parsed once. */
  private readonly parsed = new Map<string, readonly HeldMessage[]>();
  /** The same for carry files. */
  private readonly carries = new Map<string, readonly Carried[]>();
  /** Ferrets whose blob folder has been checked for orphans in this run (and not since failed to remove one). */
  private readonly swept = new Set<string>();
  /**
   * The blob files of lines still being written, by file name: written, their line not yet durable. An append is not under
   * one lock (the queue service and the deliverer each have their own), so a sweep that runs meanwhile must not take a file
   * for an orphan. A crash loses this set, and what it named is exactly the orphan the next run's sweep is for.
   */
  private readonly pending = new Set<string>();
  /** Ferrets whose last rotation failed and was reported, so a disk that stays down is said once. */
  private readonly failing = new Set<string>();

  constructor(
    private readonly state: StatePort,
    private readonly rotateEvents: number = ROTATE_EVENTS,
    private readonly rotationFailed: (failure: RotationFailure) => void = () => undefined,
  ) {}

  /** Every message, a big one with the preview its line holds: its whole text is read only by {@link textOf}. */
  async messages(id: SessionId): Promise<readonly QueuedMessage[]> {
    const held = await this.current(id);
    held.answer ??= mergeByOrder(held.sealed.ordered, held.fold.messages).map(entry => entry.message);
    return held.answer;
  }

  /**
   * The text to type for a message about to be handed over: a small one is its own text, a big one is read back from its
   * file and proved against its digest. `undefined` when the file is missing or is not the text that was accepted:
   * delivering a stand-in text would be wrong. Nothing is kept, so only the message being typed is ever in memory.
   */
  async textOf(id: SessionId, message: QueuedMessage): Promise<string | undefined> {
    const ref = (await this.current(id)).blobs.get(message.id);
    return ref === undefined ? message.text : await this.blobText(id, ref);
  }

  private blobName(id: SessionId, ref: QueueBlobRef): string {
    return `${id}~${ref.id}`;
  }

  /** A big message's text, or `undefined` when its file is absent or is not the text that was accepted. */
  private async blobText(id: SessionId, ref: QueueBlobRef): Promise<string | undefined> {
    const read = await this.state.read(QUEUE_BLOB_STATE, this.blobName(id, ref));
    if (!read.ok || read.value === undefined) return undefined;
    const bytes = read.value as Uint8Array;
    if (bytes.byteLength !== ref.size || createHash('sha256').update(bytes).digest('hex') !== ref.sha256)
      return undefined;
    return Buffer.from(bytes).toString('utf8');
  }

  /**
   * A big text written once as its own file, and the event as the queue line holds it: a preview in the text's place and
   * the reference beside it. Nothing here touches the queue, so a crash after it leaves one unreferenced file at most.
   */
  private async stored(
    id: SessionId,
    held: Held,
    event: QueueEvent,
  ): Promise<{ readonly line: QueueEvent; readonly ref?: QueueBlobRef; readonly written?: string }> {
    if (event.kind !== 'enqueued' && event.kind !== 'edited') return { line: event };
    const text = event.kind === 'enqueued' ? event.message.text : event.text;
    if (!isBig(text)) return { line: event };
    const messageId = event.kind === 'enqueued' ? event.message.id : event.id;
    const revision = event.kind === 'enqueued' ? event.message.revision : event.revision;
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.byteLength > MAX_BLOB_BYTES)
      throw new Error(
        `a queued message may hold ${MAX_BLOB_BYTES} bytes of text, and this one holds ${bytes.byteLength}`,
      );
    const preview = previewOf(text);
    const previewed: QueueEvent =
      event.kind === 'enqueued'
        ? { ...event, message: { ...event.message, text: preview } }
        : { ...event, text: preview };
    // A retried request for a message already accepted changes nothing, so it gets no file.
    if (event.kind === 'enqueued' && (this.find(held, messageId) !== undefined || held.sealed.ids.has(messageId)))
      return { line: previewed };
    const ref: QueueBlobRef = {
      id: blobId(messageId, revision),
      size: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const name = this.blobName(id, ref);
    this.pending.add(name);
    try {
      await this.state.write(QUEUE_BLOB_STATE, bytes, name);
    } catch (error) {
      this.pending.delete(name);
      throw error;
    }
    return { line: { ...previewed, blob: ref } as unknown as QueueEvent, ref, written: name };
  }

  private find(held: Held, messageId: string): QueuedMessage | undefined {
    return held.fold.messages.find(entry => entry.message.id === messageId)?.message;
  }

  /**
   * Applies one event to a fold and keeps the blob references in step: a reference is adopted only when the fold took
   * the event, and the ones that stopped being needed (the message left `queued`/`typing`, its text was replaced, or
   * the event changed nothing) are returned so their files can go.
   */
  private applyTo(held: Held, event: QueueEvent, ref: QueueBlobRef | undefined): readonly QueueBlobRef[] {
    const id = event.kind === 'enqueued' ? event.message.id : event.id;
    if (ref === undefined && !held.blobs.has(id)) {
      held.fold.apply(event);
      return [];
    }
    const before = this.find(held, id);
    held.fold.apply(event);
    const after = this.find(held, id);
    const old = held.blobs.get(id);
    const dropped: QueueBlobRef[] = [];
    if (event.kind === 'enqueued') {
      if (ref !== undefined && before === undefined && after !== undefined) held.blobs.set(id, ref);
      else if (ref !== undefined) dropped.push(ref);
      return dropped;
    }
    if (event.kind === 'edited' && after !== undefined && before !== undefined && after.revision !== before.revision) {
      if (ref === undefined) held.blobs.delete(id);
      else held.blobs.set(id, ref);
      if (old !== undefined && old.id !== ref?.id) dropped.push(old);
      return dropped;
    }
    if (ref !== undefined) dropped.push(ref);
    if (old !== undefined && (after === undefined || !needsText(after.state))) {
      held.blobs.delete(id);
      dropped.push(old);
    }
    return dropped;
  }

  /** Removes blob files that are no longer needed; one that cannot be removed is found by the next sweep. */
  private async drop(id: SessionId, refs: readonly QueueBlobRef[]): Promise<void> {
    for (const ref of refs) {
      await this.state.remove(QUEUE_BLOB_STATE, this.blobName(id, ref)).catch(() => void this.swept.delete(id));
    }
  }

  /**
   * Removes this ferret's blob files that no open message refers to: what a crash between a file and its line leaves.
   * What is wanted and what is pending are read in the same breath AFTER the listing, so a file whose line lands while the
   * listing runs is seen as one or the other. With nothing kept to read them from, nothing is swept now and the next append tries.
   */
  private async sweep(id: SessionId): Promise<void> {
    const names = await this.state.list(QUEUE_BLOB_STATE);
    const held = this.held.get(id);
    if (held === undefined) return;
    const wanted = new Set([...held.blobs.values()].map(ref => this.blobName(id, ref)));
    const orphans = names.filter(
      name =>
        shardThrough(id, name) === undefined &&
        name.startsWith(`${id}~`) &&
        !wanted.has(name) &&
        !this.pending.has(name),
    );
    for (const name of orphans) await this.state.remove(QUEUE_BLOB_STATE, name);
    this.swept.add(id);
  }

  async append(id: SessionId, event: QueueEvent): Promise<void> {
    const held = await this.current(id);
    const { line, ref, written } = await this.stored(id, held, event);
    let dropped: readonly QueueBlobRef[] = [];
    try {
      try {
        await this.state.append<unknown>(QUEUE_STATE, line, id);
      } catch (error) {
        // The line did not land: the file written for it is nobody's.
        if (written !== undefined)
          await this.state.remove(QUEUE_BLOB_STATE, written).catch(() => void this.swept.delete(id));
        throw error;
      }
      const version = await this.state.version(QUEUE_STATE, id);
      // Folded in only when nobody has replaced what was kept while this waited; otherwise it is read again.
      if (this.held.get(id) === held) {
        dropped = this.applyTo(held, line, ref);
        held.etag = version?.etag;
        held.answer = undefined;
      } else {
        this.held.delete(id);
        // The read that replaced it may have missed this line, and a blob it made unneeded is not named by it: sweep it next.
        this.swept.delete(id);
        await this.current(id);
      }
    } finally {
      // Released in the same turn as the line is folded in, so a sweep sees the file as wanted or as pending, never as neither.
      if (written !== undefined) this.pending.delete(written);
    }
    // The line is durable, so the files it made unneeded go now; a crash before this leaves them for the next sweep.
    await this.drop(id, dropped);
    if (!this.swept.has(id)) await this.sweep(id).catch(() => undefined);
    // The event is durable: a rotation that fails must not fail the append, and is tried again at the next one.
    const kept = this.held.get(id);
    if (kept === undefined || kept.fold.events < this.rotateEvents) return;
    await this.rotate(id, kept).then(
      () => void this.failing.delete(id),
      async (error: unknown) => {
        this.held.delete(id);
        if (this.failing.has(id)) return;
        this.failing.add(id);
        const bytes = (await this.state.version(QUEUE_STATE, id).catch(() => undefined))?.size;
        this.rotationFailed({ ferret: id, error, events: kept.fold.events, bytes });
      },
    );
  }

  /** The live segment and shards as they stand: what was kept when the file is unchanged, else read again. */
  private async current(id: SessionId): Promise<Held> {
    const version = await this.state.version(QUEUE_STATE, id);
    const kept = this.held.get(id);
    if (kept !== undefined && kept.etag === version?.etag) return kept;
    const { header, events } = await this.readLive(id);
    const carried = await this.carriedBy(id, header);
    const sealed = await this.sealedFor(id, header.base, kept?.sealed);
    const fold = new SegmentFold(
      header,
      carried.map(({ blob: _blob, ...message }) => message),
      sealed.ids,
    );
    const blobs = new Map<string, QueueBlobRef>();
    for (const { message, blob } of carried) if (blob !== undefined) blobs.set(message.id, blob);
    const held: Held = { etag: version?.etag, fold, sealed, blobs, answer: undefined };
    for (const { event, blob } of events) this.applyTo(held, event, blob);
    this.held.set(id, held);
    return held;
  }

  /** The live file: its header (the unrotated one when it has none) and the events after it. */
  private async readLive(
    id: SessionId,
  ): Promise<{ header: QueueSegmentHeader; events: { event: QueueEvent; blob: QueueBlobRef | undefined }[] }> {
    let header: QueueSegmentHeader | undefined;
    let first = true;
    const events: { event: QueueEvent; blob: QueueBlobRef | undefined }[] = [];
    for await (const line of this.state.lines<unknown>(QUEUE_STATE, id)) {
      // Only the first record that parses can be the header; a `segment` line anywhere else is not an event.
      const head = first ? QueueSegmentHeaderSchema.safeParse(line) : undefined;
      if (head?.success === true) {
        header = head.data;
        first = false;
        continue;
      }
      const parsed = QueueEventSchema.safeParse(line);
      if (parsed.success) {
        const blob = QueueBlobRefSchema.safeParse((line as { blob?: unknown } | null)?.blob);
        events.push({ event: parsed.data, blob: blob.success ? blob.data : undefined });
        first = false;
      }
    }
    return { header: header ?? UNROTATED_SEGMENT, events };
  }

  /** The open messages a segment carries: its carry file, the one named for its `base`, parsed once. */
  private async carriedBy(id: SessionId, header: QueueSegmentHeader): Promise<readonly Carried[]> {
    if (header.carried === 0) return [];
    const name = shardName(id, header.base);
    const known = this.carries.get(name);
    if (known !== undefined) return known;
    const read = await this.state.read(QUEUE_CARRY_STATE, name);
    if (!read.ok) throw new Error(`queue carry file ${name} is unreadable: ${read.error.reason}`);
    const messages = read.value?.messages;
    // The header says how many open messages it carries: a file that is missing or holds another number is not its own.
    if (messages?.length !== header.carried)
      throw new Error(
        `queue carry file ${name} should hold ${header.carried} messages and holds ${messages?.length ?? 'none'}`,
      );
    this.carries.set(name, messages);
    return messages;
  }

  /** The shards a segment starting at `base` may use; the ones already parsed are not parsed again. */
  private async sealedFor(id: SessionId, base: number, kept: SealedShards | undefined): Promise<SealedShards> {
    if (kept?.base === base) return kept;
    // A rotation always leaves a base past zero, so a log still at zero has no shard to look for.
    if (base === 0) return new SealedShards(0, new Map());
    const shards = new Map<number, readonly HeldMessage[]>();
    for (const name of await this.shardNames(id)) {
      const through = shardThrough(id, name) as number;
      if (through > base) continue;
      shards.set(through, await this.shard(name));
    }
    return new SealedShards(base, shards);
  }

  private async shardNames(id: SessionId): Promise<readonly string[]> {
    return (await this.state.list(QUEUE_SHARD_STATE)).filter(name => shardThrough(id, name) !== undefined);
  }

  private async shard(name: string): Promise<readonly HeldMessage[]> {
    const known = this.parsed.get(name);
    if (known !== undefined) return known;
    const read = await this.state.read(QUEUE_SHARD_STATE, name);
    if (!read.ok) throw new Error(`queue shard ${name} is unreadable: ${read.error.reason}`);
    const entries = (read.value?.messages ?? []) as readonly HeldMessage[];
    this.parsed.set(name, entries);
    return entries;
  }

  /** Seals what is final into a shard and carries what is open in a file, then replaces the live file with the header alone. */
  private async rotate(id: SessionId, held: Held): Promise<void> {
    const rotation = rotationOf(held.fold);
    const { through, sealed, header, carried } = rotation;
    // A shard past the live base is a rotation that never finished: it is not part of the queue, and goes.
    for (const name of await this.shardNames(id))
      if ((shardThrough(id, name) as number) > held.fold.header.base) await this.state.remove(QUEUE_SHARD_STATE, name);
    const name = shardName(id, through);
    if (sealed.length > 0)
      await this.state.write(QUEUE_SHARD_STATE, { format: 1, through, messages: [...sealed] }, name);
    // An open message's big text stays where it is: the carry file holds the reference, not the text.
    const carriedWithBlobs: Carried[] = carried.map(entry => {
      const blob = held.blobs.get(entry.message.id);
      return blob === undefined ? entry : { ...entry, blob };
    });
    if (carried.length > 0)
      await this.state.write(QUEUE_CARRY_STATE, { format: 1, base: through, messages: carriedWithBlobs }, name);
    await this.state.write(QUEUE_STATE, [header] as never, id);
    if (sealed.length > 0) this.parsed.set(name, sealed);
    if (carried.length > 0) this.carries.set(name, carriedWithBlobs);
    const shards = held.sealed.with(through, sealed);
    const version = await this.state.version(QUEUE_STATE, id);
    this.held.set(id, {
      etag: version?.etag,
      fold: new SegmentFold(header, carried, shards.ids),
      sealed: shards,
      blobs: new Map(held.blobs),
      answer: undefined,
    });
    // Housekeeping after the rotation stood: a file it could not remove is removed by the next one.
    await this.dropOtherCarries(id, name).catch(() => undefined);
  }

  /** Removes this ferret's carry files other than the live one's: the last segment's, or a rotation that never finished. */
  private async dropOtherCarries(id: SessionId, keep: string): Promise<void> {
    const names = (await this.state.list(QUEUE_CARRY_STATE)).filter(
      name => name !== keep && shardThrough(id, name) !== undefined,
    );
    for (const name of names) {
      this.carries.delete(name);
      await this.state.remove(QUEUE_CARRY_STATE, name);
    }
  }
}
