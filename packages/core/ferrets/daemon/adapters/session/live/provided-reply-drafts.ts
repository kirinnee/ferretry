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
  readonly running?: (ferret: FerretId) => boolean;
}

interface FerretDraft {
  pending: Promise<void>;
  current?: { readonly id: string; readonly after: TailVersion | undefined };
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
  readonly #ferrets = new Map<FerretId, FerretDraft>();
  constructor(
    private readonly reads: ProvidedReplyDraftReads,
    private readonly clock: ClockPort,
  ) {}

  available(): boolean {
    return this.reads.provider() !== undefined;
  }

  /** Called at the registry's stopped/removed edge; a late sample cannot restore the ended block. */
  forget(ferret: FerretId): void {
    this.#ferrets.delete(ferret);
  }

  async draft(sessionId: string, signal: AbortSignal): Promise<DraftAnswer> {
    signal.throwIfAborted();
    const at = this.clock.now();
    const provider = this.reads.provider();
    const id = tryParseSessionId(sessionId);
    if (provider === undefined || id === undefined) return { at, draft: undefined };
    const ferret = id as unknown as FerretId;
    if (this.reads.running?.(ferret) === false) return { at, draft: undefined };
    let lane = this.#ferrets.get(ferret);
    if (lane === undefined) {
      lane = { pending: Promise.resolve() };
      this.#ferrets.set(ferret, lane);
    }
    const held = lane;
    const answer = held.pending.then(async () => {
      signal.throwIfAborted();
      if (this.#ferrets.get(ferret) !== held) return { at, draft: undefined };
      return await this.sample(id, ferret, signal, held, provider);
    });
    held.pending = answer.then(
      () => undefined,
      () => undefined,
    );
    return await answer;
  }

  private async sample(
    id: SessionId,
    ferret: FerretId,
    signal: AbortSignal,
    held: FerretDraft,
    provider: ReplyDraftSource,
  ): Promise<DraftAnswer> {
    const at = this.clock.now();
    const after = this.reads.tailHead?.(ferret);
    const draft = await provider.draft(ferret, signal, async askSignal => {
      const harness = this.reads.harness(ferret);
      if (harness?.replyDraft === undefined) return undefined;
      const state = SessionStateSchema.safeParse(await this.reads.readState(id).catch(() => undefined));
      if (!state.success || state.data.turnState !== 'working') return undefined;
      return await harness.replyDraft(ferret, askSignal);
    });
    signal.throwIfAborted();
    if (this.#ferrets.get(ferret) !== held) return { at, draft: undefined };
    if (draft === undefined) return { at, draft };
    if (held.current?.id !== draft.id) held.current = { id: draft.id, after };
    const boundary = held.current.after;
    return { at, draft: { ...draft, ...(boundary === undefined ? {} : { after: boundary }) } };
  }
}
