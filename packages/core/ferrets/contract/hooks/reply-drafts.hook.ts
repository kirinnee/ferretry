import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { FerretId } from '../ids.ts';
import type { HarnessReplyDraft } from '../kinds/harness.ts';

/**
 * The reply a ferret is writing, as the Live replies plugin answers it (`docs/reply-streaming.md`): the whole draft so far
 * under a stable id, ALREADY masked by the daemon's redaction and with a trailing run that could start a secret held back.
 * `tooLong`: the harness's draft is past `SESSION_DRAFT_MAX_CHARS`, so it is not carried at all (`text` is empty).
 */
export interface ReplyDraftReading {
  readonly id: string;
  readonly turn?: string;
  readonly text: string;
  readonly tooLong?: true;
}

/**
 * Asks the ferret's harness for its draft right now: only while the turn is working, `undefined` otherwise. Ferrets' own.
 * `signal` is the ASK's own: the source aborts it when it gives the ask up, so a hung harness read is told to stop.
 */
export type ReadHarnessDraft = (signal: AbortSignal) => Promise<HarnessReplyDraft | undefined>;

/**
 * Live replies' policy over Ferrets' read of a harness draft. `read` is the ONLY way to a harness's `replyDraft` (and so to
 * a pane capture): a source that never calls it makes no harness ask. It decides what leaves — masking before cutting,
 * the whole-draft cap, one shared ask per ferret — and a throw is read as "no draft this tick".
 */
export interface ReplyDraftSource {
  draft(ferret: FerretId, signal: AbortSignal, read: ReadHarnessDraft): Promise<ReplyDraftReading | undefined>;
}

/** The one key `ferrets.reply-drafts` is provided under: the Live replies plugin. */
export const REPLY_DRAFTS_KEY = 'streaming';

/**
 * Who streams a reply while it is written. With NO provider (the Live replies plugin is off) Ferrets sends no `draft`
 * frame, starts no sampler and never asks a harness for a draft, so a pane is never captured for one: replies appear
 * when the transcript has them, as before.
 */
export const ReplyDraftsHook = defineHook('ferrets.reply-drafts', {
  mode: 'provide',
  key: z.literal(REPLY_DRAFTS_KEY),
  value: z.custom<ReplyDraftSource>(),
  takers: ['streaming'],
});

/**
 * Whether the Live replies plugin switch is applied right now: its entry in the kernel's plugin inventory, on. No entry
 * (the plugin is not compiled in, or simple mode turned it off) is off. Runtimes' catalogue, Codex's draft provider and
 * every harness that launches a protocol route read the switch through this ONE function, so a launch and the Replies view
 * can never disagree about it.
 */
export function liveRepliesOn(kernel: {
  readonly plugins: { inventory(): readonly { readonly id: string; readonly on: boolean }[] };
}): boolean {
  return kernel.plugins.inventory().some(plugin => plugin.id === REPLY_DRAFTS_KEY && plugin.on);
}
