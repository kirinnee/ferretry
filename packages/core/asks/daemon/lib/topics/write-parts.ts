import type { Statement } from '@ferretry/kernel/worker-db';
import {
  type AgendaCreate,
  type AgendaAction,
  type AskId,
  AskForbiddenError,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  type RequestMeta,
  type TopicReplaceSchema,
  etagOf,
  raiserProblem,
  expiryOf,
  ferretExpiry,
  requestProblem,
  requireRaiserForRight,
  type StoredRequest,
  isOwner,
  requestFlag,
} from '../../../contract/v2/index.ts';
import { unwrap } from '../store/ports.ts';
import { type AskDb, idText } from '../store/rows.ts';
import { clipText } from '../../../contract/v2/text.ts';
import { NEW_ITEM_REASON } from '../near.ts';
import { insertMessage } from '../store/statements.ts';
import { carriesNoYes, insertOffers } from '../hung/statements.ts';
import { existingPatch, keepingGoal, projectionOfTopic } from './existing.ts';
import {
  type ObjectDb,
  type ObjectWrite,
  insertObject,
  planObject,
  projectionOf,
  rewriteObject,
  sizeProblem,
  wakeTopic,
  wordingOfObject,
} from './statements.ts';
import { closedByFerret, closedSentenceOf, tellReopened } from './closing.ts';
import { spokeWord } from './joining.ts';
import { moving, UNBORN } from './joining-items.ts';
import { type JoinedAtOnce, nothingMade } from './nothing-made.ts';
import { MAX_MESSAGE, reused, noDocument, mark, numberOf, type Who, type CreateOptions } from './service-parts.ts';
import type { TopicsContext } from './context.ts';
import { NO_TOPIC, type NewObjectWrite, writeAs } from './no-topic.ts';

/** The topic an agenda is written on: one of the two objects, or an old item (which is a topic under its own id). */
export async function topicRowOf(ctx: TopicsContext, ref: string): Promise<AskDb> {
  const row = await ctx.deps.store.ask(numberOf(ref));
  if (row === undefined || row.kind === 'agenda') throw new AskRefusedError(`${ref} is not a topic`, 'invalid');
  return row;
}

/** Refuses a write that would weigh more than one may once stored (nothing is committed that a read could not carry back). */
export function fitsOrRefuse(ctx: TopicsContext, write: NewObjectWrite): void {
  const problem = sizeProblem(writeAs(write, 0), ctx.deps.clock.now());
  if (problem !== undefined) throw new AskRefusedError(problem, 'too_large');
}

/** The stored Request of a create: who may set the place, and that its expiry, default and match fit the round (the pure rules are the contract's). */
export function requestOfStored(
  ctx: TopicsContext,
  fields: NonNullable<AgendaCreate['request']>,
  who: Who,
  caller: string,
  waiting: string,
  action: AgendaAction,
): StoredRequest {
  const refused = raiserProblem(fields.place, who, caller);
  if (refused !== undefined) throw new AskForbiddenError(refused);
  const written = expiryOf(fields, who.raisedBy === 'agent' ? 'ferret' : 'part');
  if ('problem' in written) throw new AskRefusedError(written.problem, 'invalid');
  const problem = requestProblem({ ...fields, expiresAt: written.expiresAt }, action, ctx.deps.clock.now());
  if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
  // A ferret's own raise waits no longer than a day: a stale row of its own cannot hold a key for months.
  const expiresAt =
    who.raisedBy === 'agent' ? ferretExpiry(written.expiresAt, ctx.deps.clock.now()) : written.expiresAt;
  return { ...fields, expiresAt, waiting: [waiting] };
}

export async function objectOf(ctx: TopicsContext, id: number): Promise<ObjectDb> {
  const found = await ctx.deps.store.one<ObjectDb>(planObject(id));
  if (found === undefined) throw noDocument(id);
  return found;
}

export interface Made {
  readonly id: AskId;
  readonly etag: string;
  readonly joined?: JoinedAtOnce;
}

/** How often an item that is to stand with another is decided anew while that one moves. */
const ATTEMPTS = 5;

/** Runs a create once per `(by, requestId)`; a retry gets the first result. */
export async function createdOf(
  ctx: TopicsContext,
  by: string,
  requestId: string,
  digest: string,
  write: NewObjectWrite,
  who: Who,
  options: CreateOptions = {},
): Promise<Made> {
  const run = async (): Promise<Made> =>
    (await ctx.receipts.once(by, requestId, digest, async () => {
      const made = await insertObjectOf(ctx, { caller: by, requestId, digest }, write, who, options);
      if (made === undefined)
        throw new AskRefusedError(
          `${who.from ?? 'that ferret'} already has the most open asks it may (20): answer or close one first`,
          'full',
        );
      return made;
    })) as Made;
  // A ferret's creates go one at a time, so two at once cannot both pass the near check before either is written.
  const near = options.near;
  if (options.standing !== undefined) return await ctx.creates.run(`ferret:${by}`, run);
  if (near === undefined || options.queued === true) return await run();
  const byFerret = async () => await ctx.creates.run(`ferret:${by}`, run);
  return near.scope === undefined ? await byFerret() : await ctx.creates.run(`topic:${near.scope}`, byFerret);
}

/** The one INSERT of an object; `undefined` when a statement's guard refused it (the ferret's cap, or a key somebody took first). */
async function insertObjectOf(
  ctx: TopicsContext,
  request: { readonly caller: string; readonly requestId: string; readonly digest: string },
  write: NewObjectWrite,
  who: Who,
  options: CreateOptions,
  attempt = 1,
): Promise<Made | undefined> {
  const { store, clock } = ctx.deps;
  const seen = await store.seen(request.caller, request.requestId);
  if (seen !== undefined) {
    if (seen.digest !== request.digest) throw reused(request.requestId);
    return JSON.parse(seen.result) as Made;
  }
  // A topic the owner closed: a ferret's own new item is refused with the sentence; what a part of the machine or a Request raises is
  // NEVER lost, it is raised on no topic and the topic stays shut (the guard in the SQL below holds the race the same way).
  let wake = options.wake;
  let placed = write;
  if (wake !== undefined) {
    const sentence = await closedSentenceOf(ctx, wake);
    if (sentence !== undefined) {
      if (who.raisedBy === 'agent' && write.request === undefined) throw new AskRefusedError(sentence, 'invalid');
      wake = undefined;
      placed = { ...write, topicId: NO_TOPIC };
    }
  }
  // After the replay: a lost response finds its own item, never refuses it.
  if (options.near !== undefined && options.near.reason === undefined) {
    const sentence = await options.near.sentence();
    if (sentence !== undefined) throw new AskRefusedError(sentence, 'invalid');
  }
  const at = clock.now();
  const standing = async (id: number) => await options.standing?.({ id, write: writeAs(placed, id), at });
  // Every reason against it is found before a number is taken.
  await standing(UNBORN);
  const id = await store.nextId();
  const stood = await standing(id);
  const result: Made = {
    id: idText(id),
    etag: etagOf(idText(id), stood === undefined ? 1 : 2),
    ...(stood === undefined ? {} : { joined: stood.joined }),
  };
  const statements: Statement[] = [
    ...insertObject({
      id,
      write: writeAs(placed, id),
      raiser: request.caller,
      ...who,
      ...(options.about === undefined ? {} : { about: options.about }),
      at,
      closesAtOnce: stood !== undefined,
      ...(options.raiseKey === undefined ? {} : { raiseKey: options.raiseKey }),
    }),
    ...(options.offer === undefined ? [] : insertOffers(options.offer, id)),
    // The reason it is a new one is its first message, written with it.
    ...(options.near?.reason === undefined || options.near.reason === ''
      ? []
      : [insertMessage(id, request.caller, clipText(`${NEW_ITEM_REASON}${options.near.reason}`, MAX_MESSAGE), at)]),
    // The topic comes back in the same transaction (an archived one is open again), and a topic gone since is a refusal.
    ...(wake === undefined ? [] : [wakeTopic(wake, at)]),
  ];
  // The item is written and stands with the other in one commit: nobody ever reads it open.
  const alone = statements.length;
  if (stood !== undefined) statements.push(carriesNoYes(id), ...stood.statements);
  const touched = stood?.touched.filter(each => each !== id) ?? [];
  const done = await store.commit({
    request: { ...request, result: JSON.stringify(result) },
    statements,
    changes: [mark(id), ...(wake === undefined ? [] : [mark(wake)]), ...touched.map(mark)],
  });
  if (!done.ok && done.error.kind === 'stale') {
    if (done.error.statement === alone)
      throw nothingMade(
        new AskRefusedError('a plan of yours waits for the yes of the owner on such an item', 'invalid'),
      );
    // The other one moved between the read and the write: it is decided anew, on what stands there now.
    if (done.error.statement !== undefined && done.error.statement > alone) {
      if (attempt >= ATTEMPTS) throw nothingMade(moving());
      return await insertObjectOf(ctx, request, write, who, options, attempt + 1);
    }
    if (wake !== undefined && done.error.statement === statements.length - 1) {
      // The close landed between the read and the write: a program's or a Request's item is raised again on no topic, a ferret's is refused.
      if (who.raisedBy !== 'agent' || write.request !== undefined)
        return await insertObjectOf(ctx, request, { ...write, topicId: NO_TOPIC }, who, {
          ...options,
          wake: undefined,
        });
      throw new AskRefusedError(`${idText(wake)} is no longer an open topic: read it again`, 'stale');
    }
    // Statement 0 is the insert (a ferret already holding 20 open asks); the raise key's own is a request somebody made first.
    return undefined;
  }
  const answer = unwrap(done);
  if (!answer.replayed) {
    for (const each of [id, ...touched]) ctx.deps.publish.changed({ ask: idText(each) });
    await stood?.tell?.();
  }
  return JSON.parse(answer.result) as Made;
}

/** Whether a write is a ferret's own on its own item with no Request: the only writer a topic the owner closed refuses. */
const ferretsOwn = (by: string, row: AskDb): boolean =>
  !isOwner(by) &&
  row.raised_by === 'agent' &&
  requestFlag({ type: row.kind, raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key }).request ===
    undefined;

/**
 * A whole write of an existing object, once per request id, alone on its ask (the same queue its replies and `apply` wait in). A
 * document that says what the object already says is a no-op (no version, whatever its etag); otherwise the etag must be the current one.
 */
export async function replacedOf(
  ctx: TopicsContext,
  by: string,
  requestId: string,
  digest: string,
  ref: AskRef,
  kind: 'topic' | 'agenda',
  etag: string,
  decide: (row: AskDb) => Promise<{
    readonly write: ObjectWrite;
    readonly reopen: boolean;
    /** Whose turn it is after the write (`new-need.ts`). */
    readonly turn?: 'owner' | 'ferret' | undefined;
    readonly wake?: number | undefined;
    /** The page (without his ticks) differs from the stored one while the words may not: not a no-op. */
    readonly pageChanged?: boolean;
    /** The owner wrote it: when topics are joined into it, the time is noted on the topic in the same commit (an Undo never gives back a wider word). */
    readonly spoke?: boolean;
  }>,
): Promise<{ readonly etag: string; readonly changed: boolean }> {
  return (await ctx.receipts.once(by, requestId, digest, async () => {
    return await ctx.deps.asks.exclusive(ref, async () => {
      const { store, clock } = ctx.deps;
      const seen = await store.seen(by, requestId);
      if (seen !== undefined) {
        if (seen.digest !== digest) throw reused(requestId);
        return JSON.parse(seen.result) as { etag: string; changed: boolean };
      }
      const row = await store.ask(numberOf(ref));
      if (row === undefined || row.kind !== kind) throw new AskNotFoundError(ref);
      const decided = await decide(row);
      // After the writer's own checks, before anything is stored: every whole write of an agenda or a topic comes through here.
      requireRaiserForRight(by, { raiser: row.raiser, raiseKey: row.raise_key });
      const { write, reopen, turn, pageChanged, spoke } = decided;
      let wake = decided.wake;
      // A topic the owner closed: only a ferret's own item without a Request is refused; the owner's write and a part's or a Request's next
      // word are written WITHOUT the wake, so the topic stays shut and no sentence meets a writer it was not meant for.
      if (wake !== undefined) {
        const sentence = await closedSentenceOf(ctx, wake);
        if (sentence !== undefined) {
          if (ferretsOwn(by, row)) throw new AskRefusedError(sentence, 'invalid');
          wake = undefined;
        }
      }
      const shut = wake === undefined || row.raised_by !== 'agent' ? undefined : await closedByFerret(ctx, wake);
      const current = etagOf(idText(row.id), row.version);
      if (wordingOfObject(write) === row.wording && !reopen && pageChanged !== true) {
        // The same word again leaves no version, only the note that he said it.
        if (spoke === true) {
          const at = clock.now();
          unwrap(
            await store.commit({
              request: { caller: by, requestId: `${requestId}:spoke`, digest, result: '{}' },
              statements: [spokeWord(row.id, at)],
              changes: [],
            }),
          );
        }
        return { etag: current, changed: false };
      }
      if (etag !== current)
        throw new AskRefusedError(
          `${ref} changed since you read it: read it again, then write the whole of it`,
          'stale',
        );
      fitsOrRefuse(ctx, write);
      const next = etagOf(idText(row.id), row.version + 1);
      const result = { etag: next, changed: true };
      const at = clock.now();
      const statements = [
        ...rewriteObject({ id: row.id, version: row.version, write, reopen, turn, at, by }),
        ...(spoke === true ? [spokeWord(row.id, at)] : []),
        ...(wake === undefined ? [] : [wakeTopic(wake, at)]),
      ];
      let done = await store.commit({
        request: { caller: by, requestId, digest, result: JSON.stringify(result) },
        statements,
        changes: [mark(row.id), ...(wake === undefined ? [] : [mark(wake)])],
      });
      // The close landed between the read and the write (only the wake, the last statement, was stale): everybody but a ferret's own item is
      // written again WITHOUT the wake, so the topic stays shut and the word is not lost.
      if (
        !done.ok &&
        done.error.kind === 'stale' &&
        wake !== undefined &&
        done.error.statement === statements.length - 1 &&
        !ferretsOwn(by, row)
      )
        done = await store.commit({
          request: { caller: by, requestId, digest, result: JSON.stringify(result) },
          statements: statements.slice(0, -1),
          changes: [mark(row.id)],
        });
      if (!done.ok && done.error.kind === 'stale')
        throw new AskRefusedError(
          `${ref} changed while you wrote it: read it again, then write the whole of it`,
          'stale',
        );
      const answer = unwrap(done);
      if (!answer.replayed) ctx.deps.publish.changed({ ask: idText(row.id) });
      // Only what this write really opened: a close of the owner that landed in between left it shut (written without the wake).
      if (!answer.replayed && shut !== undefined && (await ctx.deps.store.ask(shut.id))?.state === 'open')
        await tellReopened(ctx, by, shut, idText(row.id));
      return JSON.parse(answer.result) as { etag: string; changed: boolean };
    });
  })) as { etag: string; changed: boolean };
}

/** A topic written whole onto an OLD item: its own patch (the item's one document), so its etag, its no-op and its refusals are the item's. */
export async function replacedExistingOf(
  ctx: TopicsContext,
  caller: string,
  by: string,
  ref: AskRef,
  parsed: ReturnType<typeof TopicReplaceSchema.parse>,
  meta: RequestMeta,
): Promise<{ readonly etag: string; readonly changed: boolean }> {
  const current = await ctx.deps.asks.document(by, ref);
  if (current === undefined) throw new AskNotFoundError(ref);
  const made = existingPatch(current.document, parsed.topic, parsed.etag);
  if ('problem' in made) throw new AskRefusedError(made.problem, 'invalid');
  const stored = projectionOf(await ctx.deps.store.one<ObjectDb>(planObject(numberOf(ref))));
  return await ctx.deps.asks.patch(
    caller,
    ref,
    made.document,
    meta,
    projectionOfTopic(keepingGoal(parsed.topic, stored)),
  );
}
