/**
 * The adapter from {@link EndAsks} to Asks' own port: the Request is raised by a fixed daemon part (this plugin is in
 * `REQUEST_RAISERS`), its default is NO (a Request never says yes for the person), and the answer is consumed with
 * `closeIfRevision` so one press ends things once.
 */
import { AskIdSchema, type AsksApiV2, type CloseReason, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import { InstantSchema } from '@ferretry/std';
import type { EndAsks } from './service.ts';

/** Every end request this plugin raises has a key that starts like this (the boot sweep finds them again by it). */
export const END_KEY_PREFIX = 'terminals.end-outside:';

/** More than this many pages of end requests is not a real number of open ones. */
const MAX_PAGES = 10;

const safe = (value: string): string => value.replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 100);

export class EndAsksAdapter implements EndAsks {
  readonly #asks: Pick<AsksApiV2, 'raiseRequest' | 'show' | 'closeIfRevision' | 'close' | 'find'>;

  constructor(asks: Pick<AsksApiV2, 'raiseRequest' | 'show' | 'closeIfRevision' | 'close' | 'find'>) {
    this.#asks = asks;
  }

  async raise(input: Parameters<EndAsks['raise']>[0]): ReturnType<EndAsks['raise']> {
    const raise = this.#asks.raiseRequest;
    if (raise === undefined) return { ok: false, message: 'Asks has no Requests on this build' };
    const key = RaiseKeySchema.safeParse(input.key);
    if (!key.success) return { ok: false, message: 'this request has no key an ask can name' };
    try {
      const raised = await raise.call(
        this.#asks,
        {
          title: input.title,
          premise: input.premise,
          context: input.context,
          round: {
            action: { type: 'got-it' },
            after:
              'Nothing is ended unless you answer yes on the item. It ends by itself after 15 minutes, and then nothing is ended.',
          },
          urgency: 3,
          request: {
            place: 'request',
            expiresAt: InstantSchema.parse(input.expiresAt),
            default: 'deny',
            problemKey: input.problemKey,
            cause: 'other',
            unlocks: input.unlocks,
          },
          waiting: input.ferret,
          raiseKey: key.data,
        },
        { requestId: safe(`terminals.end-outside.raise:${input.key}`) },
      );
      return { ok: true, id: raised.id };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'the request could not be raised' };
    }
  }

  /** Undefined ONLY when Asks says the ask is not open (or does not exist); a failed read throws, it is never "not open". */
  async read(id: string): Promise<{ readonly revision: number; readonly raisedAt: string } | undefined> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return undefined;
    const full = await this.#asks.show(parsed.data);
    return full?.state === 'open' ? { revision: full.version, raisedAt: full.at } : undefined;
  }

  /** True when THIS call consumed it; false when Asks says it did not; throws when Asks cannot say. */
  async closeIfRevision(
    id: string,
    revision: number,
    reason: 'approved' | 'dismissed',
    note: string,
  ): Promise<boolean> {
    const parsed = AskIdSchema.parse(id);
    const result = await this.#asks.closeIfRevision(
      parsed,
      revision,
      { reason: reason as CloseReason, note },
      { requestId: safe(`terminals.end-outside.close-if:${parsed}:${String(revision)}:${reason}`) },
    );
    return result.consumed;
  }

  async close(id: string, reason: 'source-gone' | 'withdrawn' | 'expired', note: string): Promise<void> {
    const parsed = AskIdSchema.parse(id);
    await this.#asks.close(
      parsed,
      { reason, note },
      { requestId: safe(`terminals.end-outside.close:${parsed}:${reason}`) },
    );
  }

  /** Every end request of this plugin that is open, with the moment it was raised (the last part of its key). Throws when it cannot list. */
  async openRequests(): Promise<readonly { readonly id: string; readonly raisedAtMs: number }[]> {
    const found: { id: string; raisedAtMs: number }[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const page = await this.#asks.find({
        keyPrefix: RaiseKeySchema.parse(END_KEY_PREFIX.slice(0, -1)),
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of page.rows) {
        const full = await this.#asks.show(row.id);
        const stamp = Number(full?.raiseKey?.split(':').at(-1));
        found.push({ id: row.id, raisedAtMs: Number.isFinite(stamp) ? stamp : 0 });
      }
      if (page.next === null) return found;
      cursor = page.next;
    }
    return found;
  }
}
