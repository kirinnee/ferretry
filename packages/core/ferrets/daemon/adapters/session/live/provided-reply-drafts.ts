import type { FerretId, Harness, ReplyDraftSource, TailVersion } from '../../../../contract/index.ts';
import type { ClockPort } from '../../../lib/ports.ts';
import { SessionStateSchema } from '../../../lib/protocol/session.ts';
import { type SessionId, tryParseSessionId } from '../../../lib/session-id.ts';
import type { DraftAnswer, DraftSource } from '../../../lib/session/events/service.ts';

export interface ProvidedReplyDraftReads {
  /** The ferret's state document, unparsed (Ferrets' own store). */
  readonly readState: (id: SessionId) => Promise<unknown>;
  /** The ferret's harness, or `undefined` when none is known for it. */
  readonly harness: (ferret: FerretId) => Pick<Harness, 'replyDraft'> | undefined;
  /** The Live replies plugin's source while it is on (`ferrets.reply-drafts`), asked each time, never captured. */
  readonly provider: () => ReplyDraftSource | undefined;
  /** Captured BEFORE the harness or pane is sampled, so a final row landing during the read is later. */
  readonly tailHead?: (ferret: FerretId) => TailVersion | undefined;
}

/**
 * THE `?draft=1` SOURCE (`docs/reply-streaming.md`): the Live replies plugin's policy over Ferrets' read of the ferret's
 * harness draft.
 *
 * - No provider (the plugin is off): `available()` is false, so no sampler starts, and an ask answers "no draft" without
 *   resolving a harness or reading a state document — a harness's `replyDraft` is never called.
 * - With one, the provider is handed `read`, the ONLY way to the harness: it asks `replyDraft` only while the ferret's turn
 *   is working (the state document's `turnState`, the fact the live readout reads), and only when the harness has the member.
 *   What the provider answers — masked, held back, capped — is what the stream diffs and sends.
 */
export class ProvidedReplyDrafts implements DraftSource {
  readonly #boundaries = new Map<string, TailVersion | undefined>();
  constructor(
    private readonly reads: ProvidedReplyDraftReads,
    private readonly clock: ClockPort,
  ) {}

  available(): boolean {
    return this.reads.provider() !== undefined;
  }

  async draft(sessionId: string, signal: AbortSignal): Promise<DraftAnswer> {
    signal.throwIfAborted();
    const at = this.clock.now();
    const provider = this.reads.provider();
    const id = tryParseSessionId(sessionId);
    if (provider === undefined || id === undefined) return { at, draft: undefined };
    const ferret = id as unknown as FerretId;
    const after = this.reads.tailHead?.(ferret);
    const draft = await provider.draft(ferret, signal, async askSignal => {
      const harness = this.reads.harness(ferret);
      if (harness?.replyDraft === undefined) return undefined;
      const state = SessionStateSchema.safeParse(await this.reads.readState(id).catch(() => undefined));
      if (!state.success || state.data.turnState !== 'working') return undefined;
      return await harness.replyDraft(ferret, askSignal);
    });
    if (draft === undefined) return { at, draft };
    const key = JSON.stringify([ferret, draft.id]);
    if (!this.#boundaries.has(key)) {
      this.#boundaries.set(key, after);
      const oldest = this.#boundaries.keys().next().value;
      if (this.#boundaries.size > 512 && oldest !== undefined) this.#boundaries.delete(oldest);
    }
    const boundary = this.#boundaries.get(key);
    return { at, draft: { ...draft, ...(boundary === undefined ? {} : { after: boundary }) } };
  }
}
