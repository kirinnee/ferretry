import { heldAnswerRefused, isHeldChangeRow } from './held-change.ts';
import {
  ANSWER_IN_APP,
  REQUEST_ENDED,
  type AgendaReplyInput,
  AgendaReplyInputSchema,
  type AgendaRound,
  AskForbiddenError,
  AskRefusedError,
  type AskRef,
  type RequestMeta,
  actorOf,
  answeredInChat,
  answerOfReply,
  etagOf,
  isOwner,
  isYes,
  LEAD_CANNOT_ANSWER,
  matchProblem,
  ownerOnly,
  replyProblem,
  type StoredRequest,
} from '../../../contract/v2/index.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { type ObjectDb, planObject } from './statements.ts';
import { numberOf, type StoredAgenda } from './service-parts.ts';
import { planOpenActs } from '../hung/statements.ts';
import { objectOf } from './write-parts.ts';
import type { TopicsContext } from './context.ts';
import type { Told } from '../service.ts';

/** Words beside a Got it or a form that a part of the machine asked for, or on a Request. */
const WORDS_BESIDE_REFUSED =
  'nobody would read the words in the message box here: send it without them, they stay yours';
/** Typed words on what only a press answers: a part of the machine, or a Request (a yes to money, a sign-in, something deleted). */
const WORDS_ARE_NO_ANSWER = 'words do not answer this one: press one of its buttons';

/**
 * The owner's (or a lead's) reply to the CURRENT round. It must fit the round's action, and the etag must be the one the
 * agenda was read at, so a reply to a round the writer has since rewritten is refused. The answer itself is the asks service's
 * (the exactly-once path), and the checks run INSIDE its queue for this agenda, on the round the answer then applies to, so a
 * rewrite of the agenda and a reply to it can never both take effect: the one that comes second is refused.
 *
 * `inChat`: the reply was given in a chat outside the app (the MCP server). It answers what {@link answeredInChat} allows and nothing else,
 * whatever the reply is, a Later included: everything else is answered in the app.
 */
export async function answerAgenda(
  ctx: TopicsContext,
  caller: string,
  ref: AskRef,
  input: AgendaReplyInput,
  meta: RequestMeta,
  options: { readonly inChat: boolean } = { inChat: false },
): Promise<{ readonly until?: string } & Told> {
  const parsed = AgendaReplyInputSchema.parse(input);
  const version = Number(parsed.etag.slice(parsed.etag.indexOf('.v') + 2));
  const by = actorOf(caller, meta.by, 'answer');
  // A Request whose default already ran offers no yes: the owner's late allow is recorded as "ask again" for the raiser (never a second
  // act after the default). The expiry cannot be undone, so a Request seen expired here is expired in the queue too (checked there).
  const late = await lateYesOf(ctx, ref, parsed.reply);
  // Run inside the ask's queue, on the row as it stands: a retry of a reply already recorded never gets here (its request id answers
  // from the stamp), so every reply that does is to the CURRENT round of an agenda that is still open, at the version it was read at.
  const check = async (row: AskDb): Promise<void> => {
    if (row.state !== 'open')
      throw new AskRefusedError(row.close_reason === 'expired' ? REQUEST_ENDED : 'that ask is closed', 'closed');
    if (options.inChat && !(await inChatOf(ctx, row))) throw new AskForbiddenError(ANSWER_IN_APP);
    // A held change is opened, never answered: only a Later (it stays open) is taken.
    if (parsed.reply.type !== 'later' && isHeldChangeRow(row))
      throw new AskRefusedError(heldAnswerRefused(row), 'invalid');
    if (parsed.etag !== etagOf(idText(row.id), row.version))
      throw new AskRefusedError('the agenda changed since you read it: read it again, then reply', 'ask_changed');
    const object = await objectOf(ctx, row.id);
    const stored = JSON.parse(object.body_json) as StoredAgenda;
    const request = object.request_json === null ? undefined : (JSON.parse(object.request_json) as StoredRequest);
    // Only the owner answers a Request (or snoozes it): its waiting ferrets act on the answer, a lead's included. Authority comes before the
    // reply's shape. (An expiry moves the etag, so a yes read before it is refused above as changed, never recorded after the default.)
    if (request !== undefined && ownerOnly(request, object.expired_at) && !isOwner(by))
      throw new AskForbiddenError(LEAD_CANNOT_ANSWER);
    // Only the OWNER's Later fits every open round (2026-12-23). A lead keeps today's rule: its later must fit a round that asks for it.
    const asked = (stored.rounds.at(-1) as AgendaRound).action;
    if (parsed.reply.type === 'later' && asked.type !== 'later' && !isOwner(by))
      throw new AskRefusedError(`this round asks for ${asked.type}; the reply is later`, 'invalid');
    if (parsed.reply.type === 'words' && (row.raised_by !== 'agent' || request !== undefined))
      throw new AskRefusedError(WORDS_ARE_NO_ANSWER, 'invalid');
    // Words beside a Got it or a form reach a FERRET only: what a part of the machine asked reads its fields, and would drop them unseen.
    if (
      (parsed.reply.type === 'got-it' || parsed.reply.type === 'form') &&
      parsed.reply.text !== undefined &&
      (row.raised_by !== 'agent' || request !== undefined)
    )
      throw new AskRefusedError(WORDS_BESIDE_REFUSED, 'invalid');
    const problem = replyProblem(asked, parsed.reply);
    if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
    // A risky yes carries its match, checked on the round the answer applies to, before the raiser's `apply`.
    const unmatched = matchProblem(
      request,
      parsed.reply.type === 'choice' ? parsed.reply.choice : undefined,
      parsed.reply.type === 'choice' ? parsed.reply.match : undefined,
    );
    if (unmatched !== undefined) throw new AskRefusedError(unmatched, 'invalid');
  };
  if (parsed.reply.type !== 'later') {
    const answer = late ? { effect: 'ask-again' as const, text: late, version } : answerOfReply(parsed.reply, version);
    try {
      return await ctx.deps.asks.answerAgenda(caller, ref, answer, parsed.etag, meta, check);
    } catch (error) {
      if (!(error instanceof AskRefusedError) || error.code !== 'closed') throw error;
      const taken = await ctx.deps.asks.lateAnswer?.(caller, ref, answer, meta);
      if (taken === undefined) throw error;
      if (taken === 'applied') return {};
      // The same question is up again for this very reply: it goes there, and is recorded there.
      const again = { ...parsed, etag: etagOf(taken.ask, taken.version) };
      return await answerAgenda(ctx, caller, taken.ask, again, meta, options);
    }
  }
  // A later with no time returns after LATER_DEFAULT_DAYS (the asks service sets it); the time recorded is what comes back.
  const parked = await ctx.deps.asks.snoozeAgenda(
    caller,
    ref,
    { version, ...(parsed.reply.until === undefined ? {} : { until: parsed.reply.until }) },
    parsed.etag,
    meta,
    check,
  );
  return { until: parked.until };
}

/** Whether the agenda on this row is one that may be answered in a chat ({@link answeredInChat}), by what is stored with it. */
async function inChatOf(ctx: TopicsContext, row: AskDb): Promise<boolean> {
  const request = (await objectOf(ctx, row.id)).request_json ?? undefined;
  const acts = (await ctx.deps.store.one<{ n: number }>(planOpenActs(row.id)))?.n ?? 0;
  return answeredInChat({ raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key, request, acts });
}

/** Whether a reply is a yes the Request names (a choice of one of its yes options). */
function yesOfReply(request: StoredRequest, reply: AgendaReplyInput['reply']): boolean {
  return isYes(request, reply.type === 'choice' ? { effect: 'choose', choice: reply.choice } : undefined);
}

/** What to tell the raiser when the owner says yes to a Request whose default already ran, or undefined: it is not that. */
async function lateYesOf(
  ctx: TopicsContext,
  ref: AskRef,
  reply: AgendaReplyInput['reply'],
): Promise<string | undefined> {
  const found = await ctx.deps.store.one<ObjectDb>(planObject(numberOf(ref)));
  if (found?.request_json == null || found.expired_at === null) return undefined;
  const request = JSON.parse(found.request_json) as StoredRequest;
  return yesOfReply(request, reply)
    ? `ask-again: the owner allowed it after it expired (${request.expired?.default ?? request.default} was used); raise it again`
    : undefined;
}
