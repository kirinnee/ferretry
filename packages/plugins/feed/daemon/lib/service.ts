/**
 * The feed this machine follows: what it holds, the one read that keeps it current, and what it answers.
 *
 * A read NEVER replaces a good feed with a bad one. Unreachable, unsigned, tampered, rolled back, expired or unknown-key
 * all end the same way: the list already held stays in effect and the sentence says so, with how old that list is.
 * The hourly job and a person's Refresh share ONE read at a time, so pressing Refresh during the hourly read waits for
 * it instead of starting a second.
 */
import type { Log } from '@ferretry/kernel/contract';
import { instantFromEpochMs } from '@ferretry/std';
import type { Feed, FeedRead, FeedStatus, FeedView } from '../../contract/index.ts';
import type { FeedDocuments, FeedSource } from './ports.ts';
import { type FeedCrypto, hasFeedKey, judgeFeed, parseEnvelope, verifyEnvelope } from './verify.ts';
import { agoWords } from './words.ts';

export interface FeedServiceDeps {
  readonly source: FeedSource;
  readonly documents: FeedDocuments;
  readonly crypto: FeedCrypto;
  /** The compiled key slots (or a test's own): empty ones verify nothing. */
  readonly keys: readonly string[];
  readonly nowMs: () => number;
  readonly log: Log;
  /** Told after a newer verified feed is in effect. Must not throw. */
  readonly onChanged: (sequence: number) => void;
}

interface Held {
  readonly feed: Feed;
  readonly readAt: number;
}

const idCount = (feed: Feed): number => Object.values(feed.models).reduce((total, ids) => total + ids.length, 0);

export class FeedService {
  #held: Held | undefined;
  #loading: Promise<void> | undefined;
  #running: Promise<FeedRead> | undefined;
  #last: FeedRead | undefined;

  constructor(private readonly deps: FeedServiceDeps) {}

  /** Starts from the last good feed on disk, checked again against the compiled keys; anything else is "none held". */
  #load(): Promise<void> {
    // ONE load that every caller waits for: a caller that arrived while it was reading must not see "nothing held".
    this.#loading ??= this.#loadOnce();
    return this.#loading;
  }

  async #loadOnce(): Promise<void> {
    const held = await this.deps.documents.read();
    if (held === undefined) return;
    const verified = await verifyEnvelope(this.deps.crypto, this.deps.keys, held.envelope);
    if (!verified.ok) {
      this.deps.log.warn('the model feed kept on disk no longer verifies; ignoring it', { reason: verified.error });
      return;
    }
    this.#held = { feed: verified.value, readAt: Date.parse(held.readAt) };
  }

  /** Reads the feed now, or joins the read already running. Never throws for an ordinary failure. */
  refresh(signal: AbortSignal = new AbortController().signal): Promise<FeedRead> {
    this.#running ??= this.#read(signal).finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #read(signal: AbortSignal): Promise<FeedRead> {
    await this.#load();
    const now = this.deps.nowMs();
    const finish = (outcome: FeedRead['outcome'], sentence: string): FeedRead => {
      this.#last = { at: instantFromEpochMs(now), outcome, sentence };
      return this.#last;
    };
    const kept = (): string =>
      this.#held === undefined ? 'no list held yet' : `kept the list from ${agoWords(now - this.#held.readAt)}`;

    // A build with no key compiled in can never accept a feed, so it does not ask the origin at all.
    if (!(await hasFeedKey(this.deps.crypto, this.deps.keys)))
      return finish(
        'not-set-up',
        'model feed not set up on this build: no key compiled in; the curated model lists stay in effect',
      );

    const body = await this.deps.source.read(signal);
    if (body.kind === 'failed')
      return finish('unreachable', `model feed could not be read (${body.reason}): ${kept()}`);
    const refuse = (reason: string): FeedRead => finish('refused', `model feed unverified: ${reason}; ${kept()}`);

    const envelope = parseEnvelope(body.text);
    if (!envelope.ok) return refuse(envelope.error);
    const verified = await verifyEnvelope(this.deps.crypto, this.deps.keys, envelope.value);
    if (!verified.ok) return refuse(verified.error);
    const feed = verified.value;
    const judged = judgeFeed(feed, this.#held?.feed.sequence, now);
    if (judged.kind === 'refuse') return refuse(judged.reason);
    if (judged.kind === 'same') {
      // Confirmed again: the list is as fresh as this read, though nothing new was written.
      if (this.#held !== undefined) this.#held = { ...this.#held, readAt: now };
      return finish('unchanged', `model feed is up to date (sequence ${String(feed.sequence)})`);
    }

    await this.deps.documents
      .write({ envelope: envelope.value, readAt: instantFromEpochMs(now) })
      .catch((error: unknown) =>
        this.deps.log.warn('the model feed could not be saved; it stays in effect until restart', {
          reason: error instanceof Error ? error.message : 'unknown',
        }),
      );
    // The held feed and the read that brought it are set together, AFTER the save: a status read during a slow save sees
    // the old picture whole, never a fresh feed with no last read.
    this.#held = { feed, readAt: now };
    const read = finish(
      'updated',
      `model feed read: sequence ${String(feed.sequence)}, ${String(idCount(feed))} model ids from ${String(Object.keys(feed.models).length)} providers`,
    );
    this.deps.onChanged(feed.sequence);
    return read;
  }

  /** The model ids the held feed lists for a provider. */
  async models(provider: string): Promise<readonly string[]> {
    await this.#load();
    const models = this.#held?.feed.models;
    return models !== undefined && Object.hasOwn(models, provider) ? (models[provider] ?? []) : [];
  }

  async status(): Promise<FeedStatus> {
    await this.#load();
    const last = this.#last === undefined ? {} : { last: this.#last };
    const held = this.#held;
    if (held === undefined)
      return {
        state: 'none',
        modelCount: 0,
        ...last,
        sentence:
          this.#last === undefined ? 'no model feed held yet' : `no model feed held yet; ${this.#last.sentence}`,
      };
    const now = this.deps.nowMs();
    const stale = Date.parse(held.feed.expires) <= now;
    const sentence = stale
      ? `model feed is old: issued ${agoWords(now - Date.parse(held.feed.issuedAt))}, past its expiry; a fresh one is awaited`
      : `model feed from ${agoWords(now - Date.parse(held.feed.issuedAt))}, ${String(idCount(held.feed))} model ids`;
    return {
      state: stale ? 'stale' : 'fresh',
      sequence: held.feed.sequence,
      issuedAt: held.feed.issuedAt,
      expires: held.feed.expires,
      readAt: instantFromEpochMs(held.readAt),
      modelCount: idCount(held.feed),
      ...last,
      sentence,
    };
  }

  async view(): Promise<FeedView> {
    await this.#load();
    return { status: await this.status(), models: this.#held?.feed.models ?? {} };
  }
}
